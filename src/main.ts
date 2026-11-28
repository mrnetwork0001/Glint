/// <reference types="vite/client" />
/**
 * Glint glasses app entry + desktop "browser twin" companion.
 *
 * - Inside the Even Hub WebView the HUD drives the real G2 glasses through the SDK bridge.
 * - In a desktop browser the same HUD renders into a 576x288 twin and the buttons emulate the ring.
 * - Around the display sits the console: a sidebar (src/app/sidebar.ts), one view per sidebar item
 *   (src/app/router.ts) and a glasses column that stays in sight in every view.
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
import { buildCallVerdict, CALL_VERDICT_DISCLAIMER, callVerdictForSignal } from './domain/call_verdict.ts';
import { secondOpinionForSignal } from './domain/second_opinion.ts';
import { LIQ_METER } from './domain/wallet_view.ts';
import { isHlTestnetExplorerUrl } from './miniapp/api_types.ts';
import { icon } from './app/icons.ts';
import { hyperliquidError, polymarketStatus } from './app/service_status.ts';
import { PHONE_QUERY, startRouter, viewHref, type Router, type ViewId } from './app/router.ts';
import { mountDisplayPanel, type DisplayPanel } from './app/display_panel.ts';
import { MARK, brandHtml, moreRowsHtml, mountSidebar, navMeta, rowHtml, setNavState, sidebarHtml, tabbarHtml, type NavCounts } from './app/sidebar.ts';
import type { ExecutionReceipt, HydratedSignal, PairingSession, SafetyCheckItem, SmartDraft } from './types/glint.ts';
import type {
  AskAnswer,
  AssistSource,
  CallOutcomeEvent,
  CallVerdict,
  OpinionFactor,
  PriceAlert,
  PriceAlertEvent,
  RecordSizing,
  SecondOpinion,
  ThreadAssist,
  WalletPosition,
  WalletReceivedEvent,
  WalletTrust,
  WalletView,
} from './types/glint_plus.ts';

const API_BASE: string = (import.meta.env?.VITE_GLINT_API_BASE as string | undefined) ?? '';
const api = createGlintApi({ base: API_BASE });
const bridge = new InteractiveBrowserBridge();
// Inside the Even app the glasses report their status through the bridge. The Even Hub simulator
// never sends one, so until a status arrives the console says it runs in Even Hub instead of
// claiming the glasses are disconnected.
let deviceStatusSeen = false;
bridge.onDeviceStatusChanged(() => {
  deviceStatusSeen = true;
});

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
/** Graded calls the wearer acted on, newest first (GET /api/outcomes and the `call_outcome` event). */
let callOutcomes: CallOutcomeEvent[] = [];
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

/** The view on screen. Every view stays in the DOM; the router shows one. */
let router: Router | null = null;
/** The glasses panel's open or folded state (src/app/display_panel.ts). */
let displayPanel: DisplayPanel | null = null;
let currentView: ViewId = 'overview';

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

/** Trust Wallet links built by the server (documented https link + trust:// URI); anything else is dropped. */
function trustLinks(trustLink: string, trustUri: string): string {
  const out: string[] = [];
  try {
    const u = new URL(trustLink);
    if (u.protocol === 'https:' && u.hostname === 'link.trustwallet.com' && u.pathname === '/send') {
      out.push(`<a href="${esc(u.href)}" target="_blank" rel="noopener noreferrer">Open in Trust Wallet</a>`);
    }
  } catch {
    // ignore
  }
  if (/^trust:\/\/send\?/.test(trustUri)) out.push(`<a href="${esc(trustUri)}">trust:// link</a>`);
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

// The desktop twin cannot close itself: say what the glasses would do on the first page's double tap.
if (typeof window !== 'undefined') {
  window.addEventListener('glint:exit-requested', () => {
    flash('typed-msg', 'On the glasses, double tap here opens the exit confirmation. The browser copy stays open.', 'muted');
  });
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
    ? `This device is not paired. Pair it in <a href="${viewHref('pairing')}">Pairing</a>. <span class="muted">The server said: ${said}</span>`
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
    <span class="pad__name">${n ? `<span class="pad__n" aria-hidden="true">${n}</span>` : ''}${label}</span>
    <span class="pad__sub"${opts.subId ? ` id="${opts.subId}"` : ''}>${sub}</span>
  </button>`;
}

/**
 * A compact gesture button for the folded rail and strip: the glyph only, the name and what it does
 * in its accessible name and tooltip. It presses the full pad's button, so both behave the same.
 */
function miniGesture(target: string, glyph: string, label: string): string {
  return `<button type="button" class="dmini__btn" data-press="${target}" aria-label="${label}" data-tip="${label}">
    <svg class="pad__glyph" viewBox="0 0 80 48" aria-hidden="true">${GLYPHS[glyph]}</svg>
  </button>`;
}

/** Head of a view: mono eyebrow with its number and group, a light title, optional meta and one plain line. */
function viewHead(view: ViewId, title: string, opts: { meta?: string; lede?: string } = {}): string {
  const m = navMeta(view);
  return `<header class="vhead">
    <p class="eyebrow"><span class="eyebrow__n">${String(Math.max(m.index, 0)).padStart(2, '0')}</span><span class="eyebrow__sep" aria-hidden="true">·</span>${m.group || 'Console'}</p>
    <div class="vhead__row">
      <h1 class="vhead__title" id="${view}-title">${title}</h1>
      ${opts.meta ?? ''}
    </div>
    ${opts.lede ? `<p class="vhead__lede">${opts.lede}</p>` : ''}
  </header>`;
}

/** A sub-heading inside a view: a mono label with a hairline running to the edge. */
function sub(title: string, id = '', tag = 'h2'): string {
  return `<${tag} class="sub"${id ? ` id="${id}"` : ''}><span>${title}</span></${tag}>`;
}

function view(id: ViewId, body: string): string {
  return `<section class="view" data-view="${id}" aria-labelledby="${id}-title" hidden>${body}</section>`;
}

/** The five frames of the main flow, named as on the landing page (Detail A, A.1 to A.5). */
const FLOW_STEPS = ['Glance', 'Drafts', 'Check', 'Undo', 'Result'];

/** The glasses menu (the OS menu of the Even app): the same 5 items, ids and order as on the glasses. */
const MENU_ITEMS = HUD_MENU_ITEMS.map((m) => ({ item: m.itemID, label: m.itemName }));

const ASK_EXAMPLES = ['How is my ETH?', 'What did I miss?', 'Is this caller any good?'];
const ALERT_COINS = ['ETH', 'SOL', 'BTC', 'TON'] as const;

function renderShell(): void {
  const root = $('app');
  if (!root) return;
  const native = bridge.isNativeEvenWebView;
  root.innerHTML = `
    <a class="skip-link" href="#main" id="skip-link">Skip to content</a>
    <div class="shell">
      ${sidebarHtml()}

      <div class="shell__col">
        <header class="topbar">
          ${brandHtml('brand--top')}
          <div class="topbar__status" id="top-status" role="status" aria-label="Connection and data"></div>
        </header>
        <div id="banner"></div>

        <div class="work">
          <aside class="glasses" id="glasses" data-display="open" aria-labelledby="display-title">
            <div class="glasses__screen">
              <div class="glasses__head">
                <button type="button" class="dsp-toggle" id="display-toggle" aria-controls="glasses" aria-expanded="true">${icon('display-hide', 'ico--hide')}${icon('display-show', 'ico--show')}<span class="dsp-toggle__t">Hide display</span><kbd class="dsp-key" aria-hidden="true">]</kbd></button>
              </div>
              <div class="glasses__bar">
                <h2 class="eyebrow" id="display-title">G2 display<span class="eyebrow__sep" aria-hidden="true">·</span><span id="device">${native ? 'On the glasses' : 'Browser copy'}</span></h2>
                <p class="frame"><span class="label">Frame</span><span class="frame__name" id="phase-label"></span></p>
              </div>
              <div class="bezel">
                <div class="g2" role="img" aria-label="Glasses display" aria-describedby="g2-text">
                  <div class="g2__screen" aria-hidden="true">
                    <div class="g2__hdr" id="g2-hdr"></div>
                    <canvas id="g2-spk-canvas" class="g2__spk" width="${G2_DISPLAY.SPARKLINE_WIDTH}" height="${G2_DISPLAY.SPARKLINE_HEIGHT}"></canvas>
                    <div class="g2__main" id="g2-main"></div>
                    <div class="g2__ftr" id="g2-ftr"></div>
                  </div>
                </div>
              </div>
              <div class="dmini" id="display-mini">
                <button type="button" class="dmini__open" id="display-mini-open" aria-controls="glasses" aria-expanded="true" aria-describedby="dmini-frame dmini-line" data-tip="Show display  ]">
                  <span class="sr-only">Show display</span>
                  <span class="dmini__screen" aria-hidden="true">
                    <span class="dmini__dot" id="dmini-dot"></span>
                    <span class="dmini__hdr" id="dmini-hdr"></span>
                    <span class="dmini__line" id="dmini-line"></span>
                  </span>
                  <span class="dmini__frame" id="dmini-frame"></span>
                </button>
                <div class="dmini__pad" role="group" aria-label="Gestures">
                  ${miniGesture('btn-tap', 'tap', 'Tap')}
                  ${miniGesture('btn-double-tap', 'double', 'Double tap')}
                  ${miniGesture('btn-swipe-down', 'next', 'Swipe down')}
                  ${miniGesture('btn-swipe-up', 'prev', 'Swipe up')}
                  ${miniGesture('btn-voice-hold', 'hold', 'Hold to talk')}
                </div>
              </div>
              <p class="sr-only" id="g2-text" aria-live="polite"></p>
            </div>

            <div class="glasses__body">
              <p class="sub glasses__phone-label"><span>What the display shows</span></p>
              <ol class="steps" id="flow-steps" aria-label="Where you are in the flow">
                ${FLOW_STEPS.map((s, i) => `<li><span class="steps__n">${i + 1}</span>${s}</li>`).join('')}
              </ol>
              <div class="outcome">
                <p class="outcome__text" id="hud-outcome" aria-live="polite"></p>
                <a class="go" id="frame-link" hidden></a>
              </div>

              <div class="glasses__block glasses__block--pad">
                <p class="sub sub--row" id="pad-title"><span>Ring and temple gestures</span><span class="sub__meta" id="input-src"></span></p>
                <div class="pad" role="group" aria-labelledby="pad-title">
                  ${padButton('btn-tap', 'tap', '', 'Tap', '', { subId: 'tap-sub', cls: 'pad__btn--primary' })}
                  ${padButton('btn-double-tap', 'double', '', 'Double tap', '', { subId: 'double-sub' })}
                  ${padButton('btn-swipe-down', 'next', '', 'Swipe down', '', { subId: 'down-sub' })}
                  ${padButton('btn-swipe-up', 'prev', '', 'Swipe up', '', { subId: 'up-sub' })}
                  ${padButton('btn-voice-hold', 'hold', '', 'Hold to talk', 'Click to start', { subId: 'mic-sub', pressed: false })}
                </div>
                <p class="form-msg" id="mic-status"></p>
              </div>

              <button type="button" class="glasses__toggle" id="btn-more-controls" aria-expanded="false" aria-controls="more-controls">
                <span>Menu, typed command and busy mode</span>${icon('chevron')}
              </button>
              <div class="glasses__more" id="more-controls">
                <div class="glasses__block">
                  <label class="sub" for="typed-input"><span>Type a command or a question</span></label>
                  <div class="field">
                    <span class="field__prompt" aria-hidden="true">&gt;</span>
                    <input type="text" id="typed-input" class="input input--cmd" maxlength="200" autocomplete="off" spellcheck="false" placeholder="long eth 100" aria-describedby="typed-hint" />
                    <button type="button" class="btn btn--primary" id="btn-typed">Send</button>
                  </div>
                  <p class="form-msg" id="typed-msg" aria-live="polite"></p>
                  <div class="suggestions" role="group" aria-label="Examples">
                    ${['Long ETH 100', 'Close half', 'Bet 100 Yes', 'Reply Watching resistance first', 'How is my ETH?', 'Tell me when ETH hits 1700']
                      .map((t) => `<button type="button" class="suggestion" data-typed="${esc(t)}">${esc(t)}</button>`)
                      .join('')}
                  </div>
                  <p class="hint" id="typed-hint">Takes what you would say: a trade or reply command, a question, or a price alert. It is marked as typed on the glasses. Orders and replies still wait for your tap.</p>
                </div>

                <div class="glasses__block">
                  <p class="sub" id="menu-title"><span>Glasses menu</span></p>
                  <div class="menu" role="group" aria-labelledby="menu-title">
                    ${MENU_ITEMS.map((m) => padButton(`btn-menu-${m.item}`, '', String(m.item), m.label, '', { subId: `menu-sub-${m.item}`, cls: 'pad__btn--menu' })).join('')}
                  </div>
                  <p class="hint">The five items of the menu on the glasses, in the same order.</p>
                </div>

                <div class="glasses__block">
                  <p class="sub" id="busy-title"><span>Busy mode</span></p>
                  <div id="busy" aria-live="polite"></div>
                  <div class="actions" role="group" aria-labelledby="busy-title">
                    <button type="button" class="btn btn--ghost btn--sm" id="btn-busy-30">Busy for 30 min</button>
                    <button type="button" class="btn btn--ghost btn--sm" id="btn-busy-on">Until I turn it off</button>
                    <button type="button" class="btn btn--ghost btn--sm" id="btn-busy-off">End busy mode</button>
                  </div>
                  <p class="hint">Only near-liquidation and stop alerts interrupt. Signals and other alerts are held and listed when it ends.</p>
                </div>

                <div class="glasses__block glasses__block--quiet">
                  <p class="sub"><span>Display payload</span></p>
                  <p class="telemetry" id="telemetry"></p>
                </div>
              </div>
            </div>
          </aside>

          <main class="views" id="main" tabindex="-1">
            ${view(
              'overview',
              `<header class="vhead vhead--overview">
                <p class="eyebrow"><span class="eyebrow__n">00</span><span class="eyebrow__sep" aria-hidden="true">·</span>Console<span class="eyebrow__sep" aria-hidden="true">·</span><span id="ov-mode">${native ? 'Even G2' : 'Browser copy of the G2'}</span></p>
                <h1 class="vhead__title vhead__title--lg" id="overview-title"></h1>
                <p class="vhead__lede" id="ov-lede"></p>
              </header>
              <div class="home" id="home"></div>
              <div id="overview"></div>`
            )}

            ${view(
              'signals',
              `${viewHead('signals', 'Signals', {
                meta: '<p class="vhead__meta" id="feed-count"></p>',
                lede: 'Messages with something to act on, newest first. Choose one to put it on the display.',
              })}
              <div class="feed" id="feed"></div>

              <details class="disclosure inject">
                <summary>Add a test message</summary>
                <div class="inject__body">
                  <p class="hint">Runs through the real server pipeline with live prices. It is marked Manual and never gets a Telegram reply.</p>
                  <div>
                    <label class="field-label" for="inj-text">Message</label>
                    <textarea id="inj-text" class="input" rows="2" maxlength="1000" placeholder="ETH breaking out, going long now"></textarea>
                  </div>
                  <div class="suggestions" role="group" aria-label="Example messages">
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
              </details>`
            )}

            ${view(
              'position-alerts',
              `${viewHead('position-alerts', 'Position alerts', {
                meta: '<p class="vhead__meta" id="guardian-count"></p>',
                lede: 'The server watches your Hyperliquid testnet positions and sends alerts here and to the glasses.',
              })}
              <div id="guardian"></div>`
            )}

            ${view(
              'price-alerts',
              `${viewHead('price-alerts', 'Price alerts', {
                meta: '<p class="vhead__meta" id="price-meta"></p>',
                lede: 'The server watches the price and interrupts the glasses when a level is crossed. By voice: “tell me when ETH hits 1700”.',
              })}
              <div id="price-alerts"></div>

              ${sub('Set an alert', 'alert-form-title')}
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
              <p class="form-msg" id="alert-msg" aria-live="polite"></p>`
            )}

            ${view(
              'safety',
              `${viewHead('safety', 'Safety checks', {
                meta: '<p class="vhead__meta" id="safety-src"></p>',
                lede: 'Nine checks run before anything leaves the glasses, plus a balance check on wallet payments. One failure blocks the action.',
              })}
              <div id="safety" aria-live="polite"></div>`
            )}

            ${view(
              'receipts',
              `${viewHead('receipts', 'Receipts', {
                meta: '<p class="vhead__meta" id="receipt-count"></p>',
                lede: 'Every receipt comes from the server. Nothing here is simulated.',
              })}
              <div id="receipts"></div>`
            )}

            ${view(
              'wallet',
              `${viewHead('wallet', 'Wallet', {
                meta: '<p class="vhead__meta" id="wallet-meta"></p>',
                lede: 'Read only. The same view opens on the glasses from the menu, or by saying “wallet”.',
              })}
              <div id="wallet"></div>
              <div class="actions">
                <button type="button" class="btn btn--ghost btn--sm" id="btn-wallet-refresh">Refresh</button>
                <button type="button" class="btn btn--ghost btn--sm" id="btn-wallet-show">Show on glasses</button>
                <p class="form-msg" id="wallet-msg" aria-live="polite"></p>
              </div>`
            )}

            ${view(
              'ask',
              `${viewHead('ask', 'Ask Glint', { lede: 'The assistant can only read data. It can never place an order.' })}
              <div class="suggestions suggestions--lead" role="group" aria-label="Example questions">
                <span class="label" aria-hidden="true">Ask</span>
                ${ASK_EXAMPLES.map((q) => `<button type="button" class="suggestion" data-ask="${esc(q)}">${esc(q)}</button>`).join('')}
              </div>
              <p class="form-msg" id="ask-msg" aria-live="polite"></p>
              <div id="ask-answer" class="ask__answer" aria-live="polite"></div>

              ${sub('Thread summary', 'thread-title')}
              <div id="thread" aria-live="polite"></div>
              <div class="actions">
                <button type="button" class="btn btn--ghost btn--sm" id="btn-thread">Summarize this chat</button>
                <p class="form-msg" id="thread-msg" aria-live="polite"></p>
              </div>`
            )}

            ${view(
              'digest',
              `${viewHead('digest', 'Digest', {
                meta: '<p class="vhead__meta" id="digest-count"></p>',
                lede: 'Chatter that was kept off the glasses. Choose Digest in the glasses menu to see it there.',
              })}
              <div id="digest"></div>`
            )}

            ${view(
              'pairing',
              `${viewHead('pairing', 'Pairing', {
                meta: '<p class="vhead__meta" id="pair-mode"></p>',
                lede: 'Nothing can be sent until this device is paired with your Telegram account.',
              })}
              <div class="pair-state" id="pair-status"></div>
              <div class="pair-form" id="pair-form">
                <label class="field-label" for="pair-input">Pairing code</label>
                <div class="field field--code">
                  <input type="text" id="pair-input" class="input input--code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" placeholder="123-456" aria-describedby="pair-msg" />
                  <button type="button" class="btn btn--primary" id="btn-pair">Pair</button>
                </div>
              </div>
              <div class="actions">
                <button type="button" class="btn btn--ghost btn--sm" id="btn-unpair" data-unpair hidden>Unpair this device</button>
                <p class="form-msg" id="pair-msg" aria-live="polite">Send /pair to the Glint bot in Telegram, or open the Glint Mini App, to get a code.</p>
              </div>`
            )}

            ${view(
              'services',
              `${viewHead('services', 'Services', {
                meta: '<p class="vhead__meta" id="services-meta"></p>',
                lede: 'What the server is connected to, as it reports it, and the limits it enforces.',
              })}
              <div id="health"></div>`
            )}

            ${view(
              'more',
              `${viewHead('more', 'More')}
              <div class="more__person" id="more-person"></div>
              ${moreRowsHtml()}
              <section class="list-group" aria-label="Help">
                <p class="nav__heading nav__heading--more"><span class="nav__heading-t">Help</span><span class="nav__rule" aria-hidden="true"></span></p>
                <ul class="rows">
                  <li>${rowHtml('/landing/', 'manual', 'Operating manual', 'How the glasses, the ring and the checks work')}</li>
                  <li>${rowHtml('/landing/#safety', 'safety', 'How Glint keeps you safe', 'The checks that run before anything is sent')}</li>
                </ul>
              </section>
              <div class="list-group" id="more-account"></div>
              <div class="more__foot" id="more-status" role="status" aria-label="Connection and data"></div>`
            )}
          </main>
        </div>

        <footer class="foot">
          <span>Orders go to Hyperliquid testnet. Polymarket actions are paper trades. No real money moves.</span>
          <a href="/landing/#safety">Read the safety section</a>
        </footer>
      </div>
    </div>
    ${tabbarHtml()}
    <div class="tip" id="nav-tip" role="tooltip"></div>
  `;
  bindStaticEvents();
  mountSidebar();
}

/**
 * On a phone the gesture strip rides with the display in the sticky band at the top, so the display can
 * be driven from any view; on a wider window it goes back to its place in the glasses column.
 * The node is moved, not copied, so its listeners and ids stay as they are.
 */
function placeGesturePad(): void {
  const pad = document.querySelector<HTMLElement>('.glasses__block--pad .pad, .glasses__screen > .pad');
  const screen = document.querySelector<HTMLElement>('.glasses__screen');
  const home = document.querySelector<HTMLElement>('.glasses__block--pad');
  if (!pad || !screen || !home) return;
  if (window.matchMedia(PHONE_QUERY).matches) {
    if (pad.parentElement !== screen) screen.appendChild(pad);
  } else if (pad.parentElement !== home) {
    home.insertBefore(pad, $('mic-status'));
  }
}

/** Shows one view and marks it in the navigation. On a user's navigation the page returns to the top. */
function showView(next: ViewId, userNavigation: boolean): void {
  currentView = next;
  document.querySelectorAll<HTMLElement>('.view').forEach((el) => {
    el.hidden = el.dataset.view !== next;
  });
  document.body.dataset.view = next;
  displayPanel?.setView(next);
  const label = next === 'more' ? 'More' : (navMeta(next).item?.label ?? 'Overview');
  document.title = `${label} · Glint console`;
  noteSeen();
  renderHome();
  updateNav();
  if (lastSnap) renderFrameLink(lastSnap);
  if (userNavigation) {
    window.scrollTo({ top: 0 });
    // Move focus with the view, so a keyboard or screen reader user lands on its content.
    $('main')?.focus({ preventScroll: true });
  }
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
  CALL_OUTCOME: 'Call result',
  WALLET_RECEIVED: 'Payment received',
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
  CALL_OUTCOME: -1,
  WALLET_RECEIVED: -1,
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
  VENUE_TESTNET_OR_PAPER_ONLY: 'Only testnet orders, paper trades and paper payments are allowed',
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
  'CALL_OUTCOME',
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
      // The first page of the app: double tap asks the glasses to close Glint (with a confirmation).
      h.double = 'Exit Glint (the glasses ask first)';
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
    case 'CALL_OUTCOME':
      tap('Back');
      h.double = 'Back';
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
    return `<span class="tag ${bad ? 'tag--bad' : 'tag--ok'}">${esc(statusLabel(r.status))}</span>${receiptTitle(r)}.`;
  }
  // A notice sends nothing to an exchange or to Telegram: the server's or the HUD's own sentence.
  if (t?.kind === 'NOTICE' && snap.phase === 'RECEIPT_TOAST') {
    if (t.tone !== 'ERROR') return esc(t.message);
    const code = /: ([A-Z0-9_]+)$/.exec(t.title)?.[1] ?? '';
    return `<span class="tag tag--bad">Not done</span>${
      SESSION_CODES.has(code) ? 'This device is not paired.' : esc(t.message)
    }`;
  }
  switch (snap.phase) {
    case 'GLANCE_READ':
      return snap.signalCount
        ? `The newest message in three lines: what the evidence says about the call, the message, then the live price and your position. The caller's record and the odds are on the safety gate.${pairing.paired ? '' : ' Pair this device before you can send anything.'}`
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
        ? `<span class="tag tag--bad">Blocked</span>${esc(vetoText(veto))}. Nothing will be sent. Double tap to go back.`
        : 'Tap to send. You get three seconds to undo.';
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
      return `The wallet frame, read again every <span class="mono">${WALLET_REFRESH_MS / 1000}</span> s while it is open. Tap to go back.`;
    case 'ASKING':
      return 'Glint is reading live data to answer. It cannot place an order. Double tap to cancel.';
    case 'ASK_ANSWER':
      return 'The answer, in up to three lines. Tap to go back.';
    case 'THREAD_LOADING':
      return 'Reading the recent messages of this chat. Nothing is sent to Telegram. Double tap to cancel.';
    case 'THREAD':
      return 'Swipe to pick a reply. A tap takes it to the safety checks; nothing is sent before that.';
    case 'PRICE_ALERT':
      return 'A price alert you set has fired. Tap or double tap to dismiss it.';
    case 'CALL_OUTCOME':
      return 'A call you acted on has been graded on real prices: how it moved, and the caller’s record after it. Tap to go back.';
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
  renderFrameLink(snap);
  const inputSrc = $('input-src');
  if (inputSrc) inputSrc.textContent = `Last input: ${inputLabel(snap.lastInputSourceLabel)}`;

  renderPad(snap);
  renderDisplayMini(snap);
  const micStatus = $('mic-status');
  if (micStatus) {
    micStatus.textContent = bridge.micError
      ? `Microphone: ${bridge.micError}`
      : bridge.isNativeEvenWebView
        ? 'Voice uses the glasses microphone and server speech-to-text.'
        : 'Voice uses this computer’s microphone and server speech-to-text.';
    micStatus.className = `form-msg ${bridge.micError ? 'err' : ''}`;
  }

  renderStatus(snap);
  renderFeed(snap);
  renderSafety(snap);
  renderBusy(snap);
  renderAsk(snap);
  renderThread(snap);
  adoptHudWallet(snap);
  refreshChrome();
}

/** Labels of the gesture pad and the glasses menu for the frame on the display. */
function renderPad(snap: HudSnapshot): void {
  const hints = padHints(snap);
  const blocked = NO_ACTION_FRAMES.has(snap.phase);
  const set = (btnId: string, subId: string, text: string, idle: boolean) => {
    const sub = $(subId);
    if (sub && sub.textContent !== text) sub.textContent = text;
    $(btnId)?.classList.toggle('is-idle', idle);
    // The compact copy on the folded rail and strip: same state, the hint in its name and tooltip.
    const mini = document.querySelector<HTMLElement>(`.dmini__btn[data-press="${btnId}"]`);
    if (mini) {
      const name = `${mini.dataset.tip?.split(':')[0] ?? ''}: ${text}`;
      if (mini.getAttribute('aria-label') !== name) mini.setAttribute('aria-label', name);
      mini.dataset.tip = name;
      mini.classList.toggle('is-idle', idle);
    }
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
  document.querySelector('.dmini__btn[data-press="btn-voice-hold"]')?.setAttribute('aria-pressed', String(snap.micActive));

  const menu: Record<number, string> = {
    1: snap.micActive ? 'Listening now' : 'Start listening',
    2: 'Balances and positions',
    3: snap.activeSignalKey ? 'Summary and replies' : 'Needs a signal first',
    4: snap.busy.enabled ? 'On. Choose to end it' : 'Off. Choose to start',
    5: snap.digestCount ? `${snap.digestCount} held back` : 'Messages held back',
  };
  for (const m of MENU_ITEMS) set(`btn-menu-${m.item}`, `menu-sub-${m.item}`, blocked ? 'Not available now' : menu[m.item], blocked);
}


/**
 * A frame that wants the wearer: the folded rail or strip names it in the accent colour.
 * It never unfolds the panel and never changes the view.
 */
function attentionLabel(snap: HudSnapshot): string | null {
  switch (snap.phase) {
    case 'SAFETY_GATE':
      return gateVeto(snap) ? 'Check blocked' : 'Safety check';
    case 'UNDO_COUNTDOWN':
      return `Undo ${snap.countdownRemaining} s`;
    case 'EXECUTING':
      return 'Sending';
    case 'GUARDIAN_ALERT':
    case 'PRICE_ALERT':
    case 'WALLET_RECEIVED':
    case 'CALL_OUTCOME':
      return PHASE_NAMES[snap.phase];
    default:
      return null;
  }
}

let lastMiniKey = '';

/**
 * The folded display: the header and the first body line of the frame, its name, and a dot that
 * pulses once per new frame. Written on every frame, folded or not, so it is current when it shows.
 */
function renderDisplayMini(snap: HudSnapshot): void {
  const attn = attentionLabel(snap);
  const line = snap.mainText.split('\n').find((l) => l.trim()) ?? '';
  const frame = attn ?? phaseName(snap);
  const set = (id: string, text: string) => {
    const el = $(id);
    if (el && el.textContent !== text) el.textContent = text;
  };
  set('dmini-hdr', snap.headerText);
  set('dmini-line', line);
  set('dmini-frame', frame);
  const aside = $('glasses');
  if (aside) {
    if (attn) aside.dataset.attn = '';
    else delete aside.dataset.attn;
  }
  const key = `${snap.phase}\n${snap.headerText}\n${snap.mainText}`;
  if (key !== lastMiniKey) {
    const dot = $('dmini-dot');
    if (dot && lastMiniKey) {
      dot.classList.remove('is-pulse');
      void dot.offsetWidth; // restart the animation
      dot.classList.add('is-pulse');
    }
    lastMiniKey = key;
  }
}

/** A status line with a small printed marker: ink square (ok), orange square (warn), orange triangle (bad), hollow (idle). */
function status(dot: 'ok' | 'warn' | 'bad' | 'idle' | 'neutral', label: string): string {
  return `<span class="status status--${dot}"><span class="mk mk--${dot}" aria-hidden="true"></span>${label}</span>`;
}

type Tone = 'ok' | 'warn' | 'bad' | 'idle';

/** The realtime link to the server, in one word. */
function linkState(): { tone: Tone; label: string } {
  switch (realtime) {
    case 'LIVE':
      return { tone: 'ok', label: 'Live' };
    case 'POLLING':
      return { tone: 'warn', label: 'Polling' };
    case 'OFFLINE':
      return { tone: 'bad', label: 'Offline' };
    case 'RECONNECTING':
      return { tone: 'idle', label: 'Reconnecting' };
    default:
      return { tone: 'idle', label: 'Connecting' };
  }
}

/** Whether the server is feeding demo signals. Not known while the server cannot be reached. */
function dataMode(): { cls: string; label: string; short: string } {
  if (!health) return healthError ? { cls: 'chip--bad', label: 'No server', short: 'Down' } : { cls: '', label: 'Checking', short: '...' };
  return health.demoMode ? { cls: 'chip--demo', label: 'Demo data', short: 'Demo' } : { cls: '', label: 'Live data', short: 'Live' };
}

/** Sidebar footer and phone top bar: the link, the data mode, and who this device is paired with. */
function renderStatus(snap: HudSnapshot | null): void {
  const device = $('device');
  if (device) {
    const html = bridge.isNativeEvenWebView
      ? snap?.connected
        ? `Glasses connected <span class="mono">${esc(snap.batteryLevel)}%</span>`
        : deviceStatusSeen
          ? 'Glasses not connected'
          : 'In Even Hub'
      : 'Browser copy';
    if (device.innerHTML !== html) device.innerHTML = html;
  }

  const link = linkState();
  const mode = dataMode();
  const chips = `<span class="chip chip--link chip--${link.tone}" data-tip="Realtime link: ${link.label} · ${mode.label}"><span class="mk mk--${link.tone}" aria-hidden="true"></span><span class="chip__t">${link.label}</span></span><span class="chip chip--mode ${mode.cls}"><span class="chip__long">${mode.label}</span><span class="chip__short" aria-hidden="true">${mode.short}</span></span>`;
  setHtml('side-status', chips);
  setHtml('top-status', chips);

  const handle = pairing.telegramHandle.split(' ')[0];
  const person = pairing.paired
    ? `<span class="person__icon" data-tip="Paired with ${esc(handle)}">${icon('person')}</span>
       <span class="person__body"><span class="person__name">${esc(handle)}</span><span class="person__sub">${pairing.demo ? 'Paired, demo' : 'Paired with Telegram'}</span></span>
       <button type="button" class="person__act" data-unpair data-tip="Unpair this device" aria-label="Unpair this device">${icon('unpair')}<span class="person__act-t">Unpair</span></button>`
    : `<span class="person__icon person__icon--off" data-tip="Not paired">${icon('person')}</span>
       <span class="person__body"><span class="person__name">Not paired</span><span class="person__sub">Nothing can be sent</span></span>
       <a class="person__act" href="${viewHref('pairing')}" data-tip="Pair this device" aria-label="Pair this device">${icon('pairing')}<span class="person__act-t">Pair</span></a>`;
  setHtml('side-person', person);

  // Phone More page: the account row at the top, Unpair at the bottom, the link and data mode under it all.
  setHtml(
    'more-person',
    pairing.paired
      ? `<ul class="rows"><li>${rowHtml(viewHref('pairing'), 'person', esc(handle), `${pairing.demo ? 'Paired, demo' : 'Paired with Telegram'}${pairing.telegramChatTitle ? `, ${esc(pairing.telegramChatTitle)}` : ''}`)}</li></ul>`
      : `<ul class="rows"><li>${rowHtml(viewHref('pairing'), 'pairing', 'Pair this device', 'Not paired. Nothing can be sent until you pair.', ' data-off')}</li></ul>`
  );
  setHtml(
    'more-account',
    pairing.paired
      ? `<ul class="rows"><li><button type="button" class="row" data-unpair><span class="row__icon">${icon('unlink')}</span><span class="row__body"><span class="row__title">Unpair this device</span><span class="row__sub">Signals stay readable. Nothing can be sent until you pair again.</span></span></button></li></ul>`
      : ''
  );
  setHtml('more-status', `<p class="more__chips">${chips}</p><p>Orders go to Hyperliquid testnet. Polymarket actions are paper trades. No real money moves.</p>`);
}

/* ------------------------- navigation state and overview ------------------- */

/** The view that explains the frame on the display, if there is one. */
function frameLink(snap: HudSnapshot): { view: ViewId; label: string } | null {
  switch (snap.phase) {
    case 'SAFETY_GATE':
    case 'UNDO_COUNTDOWN':
    case 'EXECUTING':
      return { view: 'safety', label: 'See the checks' };
    case 'RECEIPT_TOAST': {
      const t = snap.toast;
      if (t?.kind === 'RECEIPT' || t?.kind === 'CLOSED' || (t?.kind === 'FAILED' && t.outcome.kind === 'UNKNOWN')) return { view: 'receipts', label: 'Open receipts' };
      if (t?.kind === 'NOTICE' && t.tone === 'ERROR' && SESSION_CODES.has(/: ([A-Z0-9_]+)$/.exec(t.title)?.[1] ?? '')) return { view: 'pairing', label: 'Pair this device' };
      return null;
    }
    case 'GUARDIAN_ALERT':
      return { view: 'position-alerts', label: 'Open position alerts' };
    case 'PRICE_ALERT':
      return { view: 'price-alerts', label: 'Open price alerts' };
    case 'CALL_OUTCOME':
      return { view: 'receipts', label: 'Open results' };
    case 'WALLET':
      return { view: 'wallet', label: 'Open the wallet' };
    case 'ASKING':
    case 'ASK_ANSWER':
      return { view: 'ask', label: 'See the full answer' };
    case 'THREAD_LOADING':
    case 'THREAD':
      return { view: 'ask', label: 'See the summary' };
    case 'DIGEST':
      return { view: 'digest', label: 'Open the digest' };
    case 'GLANCE_READ':
      return snap.signalCount > 0 && !pairing.paired ? { view: 'pairing', label: 'Pair this device' } : null;
    default:
      return null;
  }
}

/** The quiet link beside the sentence under the display. It points; it never changes the view by itself. */
function renderFrameLink(snap: HudSnapshot): void {
  const a = $('frame-link') as HTMLAnchorElement | null;
  if (!a) return;
  const link = frameLink(snap);
  const show = Boolean(link) && link!.view !== currentView;
  a.hidden = !show;
  if (!link || !show) return;
  const html = `<span>${esc(link.label)}</span>`;
  if (a.getAttribute('href') !== viewHref(link.view)) a.setAttribute('href', viewHref(link.view));
  if (a.innerHTML !== html) a.innerHTML = html;
}

/** Live counts for the sidebar, the tab bar and the More list. */
function updateNav(): void {
  const snap = lastSnap;
  const counts: NavCounts = {
    signals: { count: hud.getSignals().length },
    'position-alerts': { urgent: guardianAlerts.filter((a) => !a.resolved).length },
    'price-alerts': { count: priceAlerts.filter((a) => a.status === 'ACTIVE').length },
    receipts: { count: receipts.length },
    digest: { count: digest?.totalCount ?? 0 },
  };
  // The frame on the display marks the view that explains it.
  if (snap?.phase === 'SAFETY_GATE') counts.safety = gateVeto(snap) ? { flag: 'blocked', flagTone: 'danger' } : { flag: 'open', flagTone: 'signal' };
  else if (snap?.phase === 'UNDO_COUNTDOWN') counts.safety = { flag: 'undo', flagTone: 'signal' };
  else if (snap?.phase === 'EXECUTING') counts.safety = { flag: 'sending', flagTone: 'signal' };
  if (snap?.phase === 'PRICE_ALERT') counts['price-alerts'] = { ...counts['price-alerts'], flag: 'fired', flagTone: 'signal' };
  setNavState(currentView, counts);
}

/** One sentence for the top of the overview: the thing that most needs the wearer, or that nothing does. */
function overviewHeadline(snap: HudSnapshot | null): { title: string; lede: string } {
  const open = guardianAlerts.filter((a) => !a.resolved).length;
  const n = hud.getSignals().length;
  if (!health && healthError) return { title: 'The server is <em>not reachable</em>.', lede: 'Nothing can be sent until it answers again.' };
  if (snap?.phase === 'SAFETY_GATE') {
    const veto = gateVeto(snap);
    return veto
      ? { title: 'A draft is <em>blocked</em> at the safety check.', lede: `${esc(vetoText(veto))}. Nothing will be sent.` }
      : { title: 'A draft is waiting at the <em>safety check</em>.', lede: 'A tap on the glasses sends it, with three seconds to undo. A double tap cancels.' };
  }
  if (snap?.phase === 'UNDO_COUNTDOWN') return { title: 'An action is in its <em>undo window</em>.', lede: 'A double tap on the glasses stops it. After that it goes to the server.' };
  if (snap?.phase === 'EXECUTING') return { title: 'Waiting for the <em>server</em>.', lede: 'The action was sent. The receipt arrives when the venue answers.' };
  if (open > 0) return { title: `${plural(open, 'position alert')} <em>open</em>.`, lede: 'A position is close to liquidation or crossed your profit or loss line.' };
  if (snap?.busy.enabled) return { title: 'Busy mode is <em>on</em>.', lede: 'Only near-liquidation and stop alerts interrupt. Everything else is held.' };
  if (!pairing.paired) {
    return { title: 'This device is <em>not paired</em>.', lede: 'You can read signals and the wallet. Pair it with Telegram before you send anything.' };
  }
  if (n > 0) return { title: `${plural(n, 'signal')} on the <em>glasses</em>.`, lede: 'Nothing needs you right now.' };
  return { title: 'Waiting for a <em>signal</em>.', lede: 'Post a message with a ticker and a direction in a Telegram group Glint follows, or add a test message.' };
}

/** Overview: a calm summary of every view, each cell linking to the full one. */
function renderOverview(): void {
  const snap = lastSnap;
  const head = overviewHeadline(snap);
  setHtml('overview-title', head.title);
  setHtml('ov-lede', `${head.lede}${health?.demoMode ? ' The signals are demo data.' : ''}`);

  const cell = (to: ViewId | null, title: string, body: string, cls = '') =>
    `<section class="cell${cls ? ` ${cls}` : ''}">
      <h2 class="cell__head">${to ? `<a href="${viewHref(to)}"><span>${title}</span></a>` : `<span>${title}</span>`}</h2>
      ${body}
    </section>`;
  const line = (to: ViewId, name: string, value: string) => `<li><a class="line" href="${viewHref(to)}"><span class="line__k">${name}</span><span class="line__v">${value}</span></a></li>`;
  const quiet = (text: string) => `<span class="muted">${text}</span>`;

  // On the display now.
  const step = snap ? phaseStep(snap) : -1;
  const link = snap ? frameLink(snap) : null;
  const display = snap
    ? `<p class="cell__figure">${esc(phaseName(snap))}</p>
       <p class="cell__mono">${esc(snap.headerText)}</p>
       <p class="cell__note">${step >= 0 ? `Step ${step + 1} of ${FLOW_STEPS.length} in the main flow` : 'Outside the main flow'}${snap.busy.enabled ? ' · busy mode on' : ''}${
         link ? ` · <a href="${viewHref(link.view)}">${esc(link.label)}</a>` : ''
       }</p>`
    : `<p class="cell__figure">${quiet('Starting')}</p>`;

  // Alerts and checks.
  const open = guardianAlerts.filter((a) => !a.resolved).length;
  const active = priceAlerts.filter((a) => a.status === 'ACTIVE').length;
  const guardianOn = Boolean((health?.integrations as Record<string, Record<string, unknown>> | undefined)?.guardian?.enabled);
  const gate =
    snap?.phase === 'SAFETY_GATE'
      ? gateVeto(snap)
        ? status('bad', 'Blocked')
        : status('warn', 'Open, waiting for your tap')
      : snap?.phase === 'UNDO_COUNTDOWN'
        ? status('warn', 'Undo window')
        : snap?.safetyEvaluation
          ? snap.safetyEvaluation.passed
            ? status('ok', 'Last run passed')
            : status('bad', 'Last run blocked')
          : quiet('Not run yet');
  const alerts = `<ul class="lines">
      ${line('safety', 'Safety check', gate)}
      ${line('position-alerts', 'Position alerts', open ? status('bad', `${open} open`) : quiet(health && !guardianOn ? 'Off' : 'None open'))}
      ${line('price-alerts', 'Price alerts', active ? `<span class="mono">${active}</span> active` : quiet('None active'))}
      ${line('digest', 'Digest', digest?.totalCount ? `<span class="mono">${digest.totalCount}</span> held back` : quiet('Nothing held back'))}
    </ul>`;

  // Newest signals.
  const signals = hud.getSignals();
  const feed = signals.length
    ? `<ol class="minifeed">${signals
        .slice(0, 3)
        .map((h) => {
          const hl = h.hyperliquid;
          const px =
            hl.tradable === false
              ? quiet('not on testnet')
              : hl.liveSource && hl.markPx > 0
                ? `${usd(hl.markPx)} <span class="${hl.change24hPct >= 0 ? 'pos' : 'neg'}">${signedPct(hl.change24hPct)}</span>`
                : quiet('no price');
          const on = snap?.activeSignalKey === signalKeyOf(h);
          return `<li${on ? ' aria-current="true"' : ''}>
            <span class="minifeed__who">${tagFor(h)}<span class="minifeed__sender">${esc(h.signal.senderHandle)}</span></span>
            <span class="minifeed__text">${esc(h.signal.distilledText)}</span>
            <span class="minifeed__px mono"><span class="signal__coin">${esc(hl.coin)}</span> ${px}</span>
            ${verdictNote(callVerdictForSignal(h))}
          </li>`;
        })
        .join('')}</ol>${signals.length > 3 ? `<p class="cell__note">${signals.length - 3} more in Signals.</p>` : ''}`
    : `<p class="cell__note">No signals yet.</p>`;

  // Wallet headline.
  const w = walletView;
  const wallet = !w
    ? `<p class="cell__figure">${quiet(walletFailure ? 'Not read' : 'Reading')}</p>${walletFailure ? `<p class="cell__note"><span class="err">The wallet could not be read.</span> ${esc(walletFailure.message)}</p>` : ''}`
    : w.status === 'LIVE'
      ? `<p class="cell__figure mono">${w.accountValueUsd === null ? 'n/a' : dollars(w.accountValueUsd)}</p>
         <p class="cell__note">${plural(w.positions.length, 'open position')}${
           w.totalUnrealizedPnlUsd === null ? '' : ` · unrealized <span class="mono ${w.totalUnrealizedPnlUsd > 0 ? 'pos' : w.totalUnrealizedPnlUsd < 0 ? 'neg' : ''}">${signedUsd(w.totalUnrealizedPnlUsd)}</span>`
         }${w.worstLiqLevel === 'DANGER' ? ` · <span class="err">a position is in the danger zone</span>` : ''}</p>`
      : w.status === 'UNAVAILABLE'
        ? `<p class="cell__figure">${quiet('Unavailable')}</p><p class="cell__note"><span class="err">Hyperliquid did not answer.</span> No balances are shown.</p>`
        : `<p class="cell__figure">${quiet('No account set')}</p><p class="cell__note">Hyperliquid testnet. Add an account address on the server to see balances.</p>`;
  const walletCell = w ? `${wallet}${trustCellNote(w.trust)}` : wallet;

  // Latest receipt.
  const r = receipts[0];
  const receipt = r
    ? `<p class="cell__figure cell__figure--sm">${receiptTitle(r)}</p>
       <p class="cell__note"><span class="tag ${r.status === 'PROTECTION_FAILED' || r.status === 'PROTECTION_FAILED_CLOSED' ? 'tag--bad' : 'tag--ok'}">${esc(statusLabel(r.status))}</span><span class="mono">${esc(new Date(r.timestamp).toLocaleTimeString())}</span>${
         receipts.length > 1 ? ` · ${receipts.length - 1} earlier` : ''
       }</p>`
    : `<p class="cell__figure">${quiet('Nothing sent yet')}</p><p class="cell__note">A receipt appears once the server has sent an order, a paper trade, a paper payment or a reply.</p>`;

  // Services.
  const items = serviceItems();
  const services = items
    ? `<ul class="svc">${items.map((it) => `<li><span class="svc__name">${esc(it.name)}</span>${status(it.dot, esc(it.state))}</li>`).join('')}</ul>`
    : `<p class="cell__note">${healthError ? `<span class="err">Not known.</span> ${esc(healthError)}` : 'Asking the server.'}</p>`;

  setHtml(
    'overview',
    `<div class="cells">
      ${cell(null, 'On the display', display, 'cell--half')}
      ${cell('safety', 'Alerts and checks', alerts, 'cell--half cell--lines')}
      ${cell('signals', 'Newest signals', feed, 'cell--full')}
      ${cell('wallet', 'Wallet', walletCell, 'cell--half')}
      ${cell('receipts', 'Latest receipt', receipt, 'cell--half')}
      ${cell('services', 'Services', services, 'cell--full')}
    </div>`
  );
}

/* ------------------------------- phone home -------------------------------- */

/**
 * What the wearer has already looked at in the console, so Home only calls out what is new.
 * Kept per device (localStorage): a time per kind, everything at or before it counts as seen.
 */
type SeenKind = 'signals' | 'price-alerts' | 'wallet';
const SEEN_KEY = 'glint.seen';

function loadSeen(): Record<SeenKind, number> {
  const empty = { signals: 0, 'price-alerts': 0, wallet: 0 };
  try {
    const v = JSON.parse(localStorage.getItem(SEEN_KEY) ?? '{}') as Partial<Record<SeenKind, unknown>>;
    return { signals: Number(v.signals) || 0, 'price-alerts': Number(v['price-alerts']) || 0, wallet: Number(v.wallet) || 0 };
  } catch {
    return empty;
  }
}

let seen = loadSeen();

function markSeen(kind: SeenKind, at: number): void {
  if (!(at > seen[kind])) return;
  seen = { ...seen, [kind]: at };
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify(seen));
  } catch {
    // Not remembered across reloads; still marked for this session.
  }
}

function newestSignalAt(): number {
  return hud.getSignals().reduce((m, h) => Math.max(m, h.signal.timestamp || 0), 0);
}

function firedAlerts(): PriceAlert[] {
  return priceAlerts.filter((a) => a.status === 'TRIGGERED' && a.triggeredAt).sort((a, b) => (b.triggeredAt ?? 0) - (a.triggeredAt ?? 0));
}

function receivedPayments(): WalletReceivedEvent[] {
  const list = [...(walletView?.trust?.received ?? [])];
  const live = lastSnap?.walletReceived;
  if (live && !list.some((r) => r.id === live.id)) list.unshift(live);
  return list.sort((a, b) => b.at - a.at);
}

/** A view the wearer has open counts as read. */
function noteSeen(): void {
  if (currentView === 'signals') markSeen('signals', newestSignalAt());
  if (currentView === 'price-alerts') markSeen('price-alerts', firedAlerts()[0]?.triggeredAt ?? 0);
  if (currentView === 'wallet') markSeen('wallet', receivedPayments()[0]?.at ?? 0);
}

function ago(at: number): string {
  const min = Math.max(0, Math.round((Date.now() - at) / 60_000));
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  return h < 24 ? `${h} h ago` : `on ${new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`;
}

interface HomeButton {
  label: string;
  /** A view to open, or an action handled by the click listener (`data-home`). */
  href?: string;
  action?: 'retry' | 'seen-signals' | 'seen-price-alerts' | 'seen-wallet';
}

interface HomeCard {
  tone: 'act' | 'danger' | 'done' | 'quiet';
  kicker: string;
  title: string;
  body: string;
  status: string;
  primary?: HomeButton;
  secondary?: HomeButton;
}

/**
 * The one card at the top of the phone Home: the first rung of the ladder that applies wins.
 *   1 server unreachable  2 not paired  3 safety check, undo window or sending
 *   4 a position alert, a fired price alert or a payment not seen yet  5 a new call  6 all clear
 */
function homeCard(snap: HudSnapshot | null): HomeCard {
  const signals = hud.getSignals();

  if (!health && healthError) {
    return {
      tone: 'danger',
      kicker: 'Server',
      title: 'Glint server not reachable',
      body: 'Nothing can be read or sent until it answers. Check that the Glint server is running, then retry.',
      status: 'The server is not answering.',
      primary: { label: 'Retry', action: 'retry' },
    };
  }
  if (!health) {
    return { tone: 'quiet', kicker: 'Server', title: 'Connecting to the Glint server', body: 'Reading the signals, the pairing and the services.', status: 'Connecting.' };
  }

  if (!pairing.paired) {
    return {
      tone: 'act',
      kicker: 'Set up',
      title: 'Pair this device',
      body:
        pairingMode === 'DEMO_BYPASS'
          ? 'Demo mode, no Telegram bot. Enter the code printed in the server log. Until then signals are readable and nothing can be sent.'
          : 'Send /pair to the Glint bot in Telegram, then enter the code it gives you. Until then signals are readable and nothing can be sent.',
      status: 'This device is not paired yet.',
      primary: { label: 'Enter the code', href: viewHref('pairing') },
    };
  }

  if (snap?.phase === 'SAFETY_GATE') {
    const veto = gateVeto(snap);
    return veto
      ? {
          tone: 'danger',
          kicker: 'Safety check',
          title: 'Blocked at the safety check',
          body: `${esc(vetoText(veto))}. Nothing will be sent. A double tap on the glasses goes back.`,
          status: 'A draft was stopped by the checks.',
          primary: { label: 'See the checks', href: viewHref('safety') },
        }
      : {
          tone: 'act',
          kicker: 'Safety check',
          title: 'Confirm on your glasses',
          body: 'A draft passed the checks and waits for you. A tap sends it, with three seconds to undo. A double tap cancels.',
          status: 'A draft is waiting for your tap.',
          primary: { label: 'See the checks', href: viewHref('safety') },
        };
  }
  if (snap?.phase === 'UNDO_COUNTDOWN') {
    return {
      tone: 'act',
      kicker: 'Undo window',
      title: `Undo window: <span class="mono">${snap.countdownRemaining}</span> s`,
      body: 'A double tap on the glasses stops it. After that it goes to the server.',
      status: 'An action is about to be sent.',
      primary: { label: 'See the checks', href: viewHref('safety') },
    };
  }
  if (snap?.phase === 'EXECUTING') {
    return {
      tone: 'act',
      kicker: 'Sending',
      title: 'Waiting for the server',
      body: 'The action was sent. The receipt arrives when the venue answers.',
      status: 'An action is on its way.',
      primary: { label: 'See the checks', href: viewHref('safety') },
    };
  }

  const open = guardianAlerts.filter((a) => !a.resolved);
  if (open.length) {
    return {
      tone: 'danger',
      kicker: 'Position alert',
      title: esc(open[0].hudLine),
      body: `${open[0].kind === 'LIQ_NEAR' ? 'A position is close to its liquidation price.' : 'A position crossed your profit or loss line.'} Raised ${ago(open[0].at)}.${open.length > 1 ? ` ${plural(open.length - 1, 'other alert')} open.` : ''}`,
      status: `${plural(open.length, 'position alert')} ${open.length === 1 ? 'needs' : 'need'} you.`,
      primary: { label: 'Open position alerts', href: viewHref('position-alerts') },
    };
  }
  const fired = firedAlerts().filter((a) => (a.triggeredAt ?? 0) > seen['price-alerts']);
  if (fired.length) {
    const a = fired[0];
    return {
      tone: 'act',
      kicker: 'Price alert',
      title: esc(a.hudLine),
      body: `It fired ${ago(a.triggeredAt ?? Date.now())}${a.triggeredPx ? ` at ${usd(a.triggeredPx)}` : ''}.${fired.length > 1 ? ` ${plural(fired.length - 1, 'other alert')} fired too.` : ''}`,
      status: `${plural(fired.length, 'price alert')} fired.`,
      primary: { label: 'Open price alerts', href: viewHref('price-alerts') },
      secondary: { label: 'Mark as seen', action: 'seen-price-alerts' },
    };
  }
  const paid = receivedPayments().filter((r) => r.at > seen.wallet);
  if (paid.length) {
    const r = paid[0];
    return {
      tone: 'act',
      kicker: 'Payment received',
      title: `<span class="mono">${esc(tokenAmount(r.amount))}</span> ${esc(r.asset)} arrived`,
      body: `On ${esc(r.chainLabel)}, ${ago(r.at)}. The balance there is now <span class="mono">${esc(tokenAmount(r.newBalance))}</span> ${esc(r.asset)}.`,
      status: `${plural(paid.length, 'payment')} received.`,
      primary: { label: 'Open the wallet', href: viewHref('wallet') },
      secondary: { label: 'Mark as seen', action: 'seen-wallet' },
    };
  }

  const fresh = signals.filter((h) => h.signal.timestamp > seen.signals);
  if (fresh.length) {
    const h = fresh[0];
    const v = callVerdictForSignal(h);
    return {
      tone: 'act',
      kicker: `New call · ${esc(h.hyperliquid.coin)}`,
      title: `New call from ${esc(h.signal.senderHandle)}`,
      body: `<span class="act__quote">${esc(h.signal.distilledText)}</span>${v ? `<span class="act__why">${verdictTag(v)}<span>${esc(reasonText(v))}</span></span>` : ''}`,
      status: `${plural(fresh.length, 'new call')} since you last looked.`,
      primary: { label: 'Open signals', href: viewHref('signals') },
      secondary: { label: 'Mark as read', action: 'seen-signals' },
    };
  }

  const last = signals.reduce<HydratedSignal | null>((m, h) => (!m || h.signal.timestamp > m.signal.timestamp ? h : m), null);
  return {
    tone: 'done',
    kicker: 'All clear',
    title: 'You’re up to date',
    body: last
      ? `Last signal at <span class="mono">${esc(clockLabel(last.signal.timestamp, Date.now()))}</span> from ${esc(last.signal.senderHandle)}. New calls show here and on the glasses.`
      : 'No signals yet. New calls show here and on the glasses.',
    status: 'Nothing needs you right now.',
    secondary: signals.length ? { label: 'Open signals', href: viewHref('signals') } : undefined,
  };
}

function homeButton(b: HomeButton, kind: 'solid' | 'outline'): string {
  const cls = `pill pill--${kind}`;
  return b.href ? `<a class="${cls}" href="${b.href}">${esc(b.label)}</a>` : `<button type="button" class="${cls}" data-home="${b.action}">${esc(b.label)}</button>`;
}

function greeting(now: Date): string {
  const h = now.getHours();
  return h >= 5 && h < 12 ? 'Good morning' : h >= 12 && h < 18 ? 'Good afternoon' : 'Good evening';
}

/** Phone Home (inside the Overview view, below 900 px): one action card, the newest calls, then optional cards. */
function renderHome(): void {
  if (!$('home')) return;
  const snap = lastSnap;
  const now = new Date();
  const card = homeCard(snap);
  const signals = hud.getSignals();
  const handle = pairing.paired ? pairing.telegramHandle.split(' ')[0] : '';

  const head = `<header class="home__head">
      <div class="home__hello">
        <p class="eyebrow">${esc(now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }))}</p>
        <h1 class="home__greet">${greeting(now)}${handle ? `<span class="home__name">${esc(handle)}</span>` : ''}</h1>
        <p class="home__status">${card.status}</p>
      </div>
      <span class="home__mark" aria-hidden="true">${MARK}</span>
    </header>`;

  const buttons = [card.primary ? homeButton(card.primary, 'solid') : '', card.secondary ? homeButton(card.secondary, 'outline') : ''].join('');
  const action = `<section class="act act--${card.tone}" aria-labelledby="act-title">
      <p class="eyebrow act__kicker">${card.kicker}</p>
      <h2 class="act__title" id="act-title">${card.title}</h2>
      <p class="act__body">${card.body}</p>
      ${buttons ? `<div class="act__btns">${buttons}</div>` : ''}
    </section>`;

  const rows = signals.slice(0, 4);
  const list = rows.length
    ? `<section class="home__block" aria-labelledby="home-calls">
        <h2 class="sub sub--row" id="home-calls"><span>Newest calls</span><a class="sub__meta home__all" href="${viewHref('signals')}">See all ${signals.length}</a></h2>
        <ul class="rows">${rows
          .map((h) => {
            const v = callVerdictForSignal(h);
            const isNew = h.signal.timestamp > seen.signals;
            return `<li><a class="row${isNew ? ' row--new' : ''}" href="${viewHref('signals')}">
              <span class="row__icon row__icon--coin">${esc(h.hyperliquid.coin)}</span>
              <span class="row__body">
                <span class="row__title"><span class="row__who">${esc(h.signal.senderHandle)}</span>${v ? verdictTag(v) : ''}</span>
                <span class="row__sub row__sub--one">${isNew ? '<span class="row__new">New</span>' : ''}${esc(h.signal.distilledText)}</span>
              </span>
            </a></li>`;
          })
          .join('')}</ul>
      </section>`
    : '';

  // Optional cards: only when they have something to say.
  const w = walletView;
  const walletCard =
    w?.status === 'LIVE' && w.accountValueUsd !== null
      ? `<a class="home-card" href="${viewHref('wallet')}">
          <span class="eyebrow">Wallet · Hyperliquid testnet</span>
          <span class="home-card__figure mono">${dollars(w.accountValueUsd)}</span>
          <span class="home-card__note">${plural(w.positions.length, 'open position')}${
            w.totalUnrealizedPnlUsd === null ? '' : ` · unrealized <span class="mono ${w.totalUnrealizedPnlUsd > 0 ? 'pos' : w.totalUnrealizedPnlUsd < 0 ? 'neg' : ''}">${signedUsd(w.totalUnrealizedPnlUsd)}</span>`
          }${w.worstLiqLevel === 'DANGER' ? ` · <span class="err">a position is in the danger zone</span>` : ''}</span>
        </a>`
      : '';
  const active = priceAlerts.filter((a) => a.status === 'ACTIVE');
  const alertsCard = active.length
    ? `<a class="home-card" href="${viewHref('price-alerts')}">
        <span class="eyebrow">Price alerts · ${active.length} active</span>
        <span class="home-card__lines">${active
          .slice(0, 3)
          .map((a) => `<span class="mono">${esc(a.hudLine)}</span>`)
          .join('')}</span>
      </a>`
    : '';
  const extra = walletCard || alertsCard ? `<div class="home__cards">${walletCard}${alertsCard}</div>` : '';

  setHtml('home', `${head}${action}${list}${extra}`);
}

/** Everything that summarizes the other views: the overview cells and the navigation badges. */
function refreshChrome(): void {
  if (!$('overview')) return;
  noteSeen();
  renderOverview();
  renderHome();
  updateNav();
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
              ${verdictLine(callVerdictForSignal(h))}
              <p class="signal__text">${esc(h.signal.distilledText)}</p>
              <p class="signal__meta"><span>${esc(track)}</span>${posText}<span>${odds}</span></p>
              ${opinionDisclosure(h, key)}
            </div>
          </div>`;
      })
      .join('')
  );
}

/* ------------------------------ call verdict ------------------------------ */

/** Tag colour of each verdict word: positive, negative, warning, or the plain outlined tag. */
const VERDICT_TAG: Record<CallVerdict['word'], string> = {
  'EVIDENCE FOR': ' tag--ok',
  'LEANS FOR': '',
  MIXED: ' tag--warn',
  'EVIDENCE AGAINST': ' tag--bad',
  'NO DATA': ' tag--off',
};

/** The verdict word as an outlined tag ('' when the message has no verdict). */
function verdictTag(v: CallVerdict | null): string {
  return v ? `<span class="tag${VERDICT_TAG[v.word] ?? ''}">${esc(v.word)}</span>` : '';
}

/** The reason without the word it starts with ("Evidence against: the caller is ..." -> "The caller is ..."): the tag already says it. */
function reasonText(v: CallVerdict): string {
  const rest = v.reason.replace(/^[A-Za-z ]+: /, '');
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}

/** Verdict first on a signal row: the word, then the one-sentence reason. */
function verdictLine(v: CallVerdict | null): string {
  return v ? `<p class="signal__meta">${verdictTag(v)}<span>${esc(reasonText(v))}</span></p>` : '';
}

/** The verdict under a row of the overview's newest signals: the word, then the reason. */
function verdictNote(v: CallVerdict | null): string {
  return v ? `<span class="minifeed__why">${verdictTag(v)}<span>${esc(reasonText(v))}</span></span>` : '';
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
      ${o ? `<p class="hint">${esc(CALL_VERDICT_DISCLAIMER)}</p>` : ''}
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
  VENUE_TESTNET_OR_PAPER_ONLY: 'Testnet or paper only',
  PAIRING_SESSION_ACTIVE: 'Paired with Telegram',
  MAX_NOTIONAL_CAP: 'Order size within limits',
  MAX_LEVERAGE_CAP: 'Leverage within limit',
  PRICE_SANITY_BAND: 'Price close to market',
  SLIPPAGE_GUARD: 'Slippage under limit',
  PROTECTIVE_TPSL_ATTACHED: 'Stop-loss and take-profit attached',
  DUPLICATE_REPLAY_GUARD: 'Not already sent',
  TELEGRAM_REPLY_SANITY: 'Reply length makes sense',
  WALLET_BALANCE_COVERS_PAYMENT: 'Wallet balance covers the payment',
};

const VENUE_NAMES: Record<string, string> = {
  HYPERLIQUID_TESTNET: 'Hyperliquid testnet',
  POLYMARKET_PAPER: 'Polymarket paper trade',
  GRAM_WALLET_TON: 'TON payment',
  TRUST_WALLET: 'Trust Wallet payment',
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
      if (o?.venue === 'TRUST_WALLET' && o.payment) {
        const p = o.payment;
        return `${o.paper ? 'Paper Trust Wallet payment of' : 'Trust Wallet link for'} <span class="mono">${esc(p.amount)} ${esc(p.asset)}</span> on ${esc(p.chainLabel)} to <span class="mono" title="${esc(p.recipient ?? '')}">${esc(p.recipient ? shortAddress(p.recipient) : 'no recipient')}</span>${
          p.recipientSource === 'MESSAGE' ? ' <span class="warn">(address from the chat: check it)</span>' : ''
        }. ${o.paper ? 'Logged only; nothing moves' : 'You sign in Trust Wallet'}`;
      }
      return o?.paper
        ? `Paper TON payment of <span class="mono">${esc(o.notionalUsd)}</span>. Logged only; nothing moves`
        : `TON payment link for <span class="mono">${esc(o?.notionalUsd)}</span>. You sign in your own wallet`;
    default:
      return 'Telegram reply only, no order';
  }
}

/** The checks as a table (nine, plus the balance check on a Trust Wallet payment), numbered and with their ids, as in the landing page's Table 3.2. */
function checksTable(rows: Array<{ id: string; name: string; detail: string; result: 'pass' | 'fail' | 'none' }>): string {
  const word = { pass: 'Pass', fail: 'Fail', none: 'Not run' };
  return `<div class="table-wrap"><table class="checks">
    <caption>In the order they run</caption>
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

/** The verdict disclaimer, once at the foot of the Safety checks view. */
function safetyDisclaimer(): string {
  return `<p class="hint">${esc(CALL_VERDICT_DISCLAIMER)}</p>`;
}

function renderSafety(snap: HudSnapshot): void {
  const src = $('safety-src');
  const ev = snap.safetyEvaluation;
  if (src) src.textContent = ev ? (snap.safetySource === 'SERVER' ? 'Checked by the server' : 'Preview. The server checks again') : 'Not run yet';
  if (!ev) {
    setHtml(
      'safety',
      `<p class="verdict verdict--none">Open a draft and tap to run the checks. Nothing is sent unless every one passes.</p>
       ${checksTable(Object.keys(CHECK_NAMES).map((id) => ({ id, name: CHECK_NAMES[id], detail: '', result: 'none' as const })))}
       ${safetyDisclaimer()}`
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
  // The verdict on this entry: the same rule the glasses apply, for the draft's own direction.
  const gateSignal = second ? hud.getSignals().find((s) => signalKeyOf(s) === snap.activeSignalKey) : undefined;
  const gateVerdict = second ? buildCallVerdict({ opinion: second.opinion, sizing: gateSignal?.sizing, direction: second.opinion.direction }) : null;
  setHtml(
    'safety',
    `${d ? `<p class="draft-line"><span class="label">${esc(draftOrigin(snap, d))}</span><span>${describeDraftPlain(d)}${suggestedReplyText(snap, d)}</span></p>` : ''}
     ${verdict}
     ${checksTable(ev.checks.map((c) => ({ id: c.id, name: CHECK_NAMES[c.id] ?? c.name, detail: checkDetail(c, d), result: c.passed ? 'pass' : 'fail' })))}
     ${
       second
         ? `<div class="subsec">
              ${sub('Evidence on this entry')}
              ${gateVerdict ? `<p class="draft-line"><span class="label">Evidence</span>${verdictTag(gateVerdict)}<span>${esc(reasonText(gateVerdict))}</span></p>` : ''}
              <p class="draft-line"><span class="label">${second.opinion.direction === 'LONG' ? 'Long' : 'Short'} ${esc(second.opinion.coin)}</span>${verdictHtml(second.opinion)}<span class="opinion__why">${esc(second.from)}</span></p>
              <table class="spec factors">
                <caption class="sr-only">Second opinion factors</caption>
                <tbody>${factorRows(second.opinion)}</tbody>
              </table>
              <p class="hint">The verdict is not one of the checks and never blocks or allows an action.</p>
            </div>`
         : ''
     }
     ${safetyDisclaimer()}`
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
    return `${a.provider === 'CLAUDE' ? 'Claude' : a.provider === 'ZEROG' ? '0G Compute' : 'Groq'}${a.model ? `, model <code>${esc(a.model)}</code>` : ''}`;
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
    rows = row('Last question', '<span class="muted">None yet. Use an example above, type one under the display, or hold to talk.</span>');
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
    <caption>Open positions, closest to liquidation first</caption>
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
  <p class="caption">Liquidation meter. A full bar is ${LIQ_METER.fullAtPct}% or more from the liquidation price; an empty one is at it. The brackets are the same meter as the glasses print it.</p>`;
}

const TRUST_ENV = '<code>GLINT_TRUST_WALLET_ADDRESS</code>';

/** One line for the Overview wallet cell: the Trust Wallet total, or why there is none. */
function trustCellNote(t: WalletTrust | undefined): string {
  if (!t) return '';
  if (t.status === 'NOT_CONFIGURED') return `<p class="cell__note">Trust Wallet not set. Add ${TRUST_ENV} on the server.</p>`;
  if (t.status === 'UNAVAILABLE') return `<p class="cell__note"><span class="err">Trust Wallet could not be read.</span> No balances are shown.</p>`;
  const total = t.totalUsd === null ? 'no priced balance' : `<span class="mono">${t.totalUsdComplete ? '' : '≥ '}${dollars(t.totalUsd)}</span>`;
  const live = t.chains.filter((c) => c.status === 'LIVE').length;
  return `<p class="cell__note">Trust Wallet ${total} · ${live} of ${t.chains.length} chains read${t.status === 'PARTIAL' ? ' · <span class="err">some chains did not answer</span>' : ''}</p>`;
}

function tokenAmount(n: number): string {
  if (!Number.isFinite(n)) return 'n/a';
  return n.toLocaleString('en-US', { maximumFractionDigits: n >= 1 ? 4 : 8 });
}

/** Per chain and asset: balance, USD value, block and status, exactly as the chains returned them. */
function trustTable(t: WalletTrust): string {
  const cell = (label: string, html: string, cls = '') => `<td data-label="${label}"${cls ? ` class="${cls}"` : ''}>${html}</td>`;
  const rows = t.chains
    .flatMap((c) => {
      const live = c.status === 'LIVE';
      const statusTag = `<span class="tag ${live ? 'tag--ok' : 'tag--bad'}">${live ? 'Live' : 'Unavailable'}</span>`;
      const block = c.blockNumber === null ? '<span class="muted">n/a</span>' : esc(c.blockNumber.toLocaleString('en-US'));
      if (!live) {
        return [
          `<tr class="is-alert">
            <th scope="row" class="ledger__what">${esc(c.label)}</th>
            ${cell('Asset', '<span class="muted">all</span>')}
            ${cell('Balance', '<span class="muted">not read</span>', 'num mono')}
            ${cell('USD', '<span class="muted">n/a</span>', 'num mono')}
            ${cell('Block', block, 'num mono')}
            ${cell('Status', `${statusTag} <span class="err">${esc(c.error ?? 'no answer')}</span>`)}
          </tr>`,
        ];
      }
      const held = c.holdings.map(
        (h) => `<tr>
          <th scope="row" class="ledger__what">${esc(c.label)}</th>
          ${cell('Asset', `${esc(h.asset)}${h.decimalsSource === 'KNOWN' && !h.native ? ' <span class="muted">(decimals from token list)</span>' : ''}`)}
          ${cell('Balance', `<span title="${esc(h.balanceUnits)} base units, ${esc(h.decimals)} decimals">${esc(tokenAmount(h.balance))}</span>`, 'num mono')}
          ${cell('USD', h.usdValue === null ? '<span class="muted">no price</span>' : dollars(h.usdValue), 'num mono')}
          ${cell('Block', block, 'num mono')}
          ${cell('Status', statusTag)}
        </tr>`
      );
      const missing = c.missing.map(
        (a) => `<tr class="is-alert">
          <th scope="row" class="ledger__what">${esc(c.label)}</th>
          ${cell('Asset', esc(a))}
          ${cell('Balance', '<span class="muted">not read</span>', 'num mono')}
          ${cell('USD', '<span class="muted">n/a</span>', 'num mono')}
          ${cell('Block', block, 'num mono')}
          ${cell('Status', '<span class="tag tag--bad">Not read</span>')}
        </tr>`
      );
      return [...held, ...missing];
    })
    .join('');
  return `<div class="table-wrap"><table class="ledger ledger--positions ledger--trust">
    <caption>Trust Wallet, read from each chain (one Multicall3 call per chain, so one block per chain)</caption>
    <thead><tr>
      <th scope="col">Chain</th><th scope="col">Asset</th><th scope="col" class="num">Balance</th><th scope="col" class="num">USD</th><th scope="col" class="num">Block</th><th scope="col">Status</th>
    </tr></thead>
    <tbody>${rows}</tbody>
  </table></div>
  <p class="caption">USDC and USDT are valued at $1; ETH and BNB at the Hyperliquid testnet mark, or not at all without one. ${
    t.chains.flatMap((c) => c.notes.map((n) => `${esc(c.label)}: ${esc(n)}.`)).join(' ')
  }</p>`;
}

/** Incoming Trust Wallet payments seen since the server started, newest first. */
function receivedTable(list: WalletReceivedEvent[]): string {
  if (list.length === 0) return `<p class="empty">No incoming USDC or USDT seen since the server started. The server compares each chain's balance with its previous read.</p>`;
  return `<div class="table-wrap"><table class="ledger ledger--price">
    <caption>Incoming payments, newest first</caption>
    <thead><tr><th scope="col">Seen</th><th scope="col">Amount</th><th scope="col">Chain</th><th scope="col" class="num">New balance</th></tr></thead>
    <tbody>${list
      .map(
        (e) => `<tr>
          <td class="ledger__fired"><time class="mono" datetime="${esc(new Date(e.at).toISOString())}">${esc(new Date(e.at).toLocaleTimeString())}</time></td>
          <th scope="row" class="ledger__what mono">+${esc(tokenAmount(e.amount))} ${esc(e.asset)}</th>
          <td>${esc(e.chainLabel)}</td>
          <td class="num mono">${esc(tokenAmount(e.newBalance))} ${esc(e.asset)}</td>
        </tr>`
      )
      .join('')}</tbody>
  </table></div>`;
}

function trustSection(t: WalletTrust | undefined): string {
  if (!t) return '';
  const head = (body: string) => `<div class="subsec">${sub('Trust Wallet')}${body}</div>`;
  if (t.status === 'NOT_CONFIGURED') return head(`<p class="empty">No Trust Wallet address set. Add your public address as ${TRUST_ENV} on the server; Glint reads Ethereum, Arbitrum, Base and BNB Chain.</p>`);
  const addr = t.address ? `<p class="caption"><span class="mono" title="${esc(t.address)}">${esc(shortAddress(t.address))}</span> · ${t.totalUsd === null ? 'no priced balance' : `total <span class="mono">${t.totalUsdComplete ? '' : '≥ '}${dollars(t.totalUsd)}</span>${t.totalUsdComplete ? '' : ' (a chain, a token or a price is missing)'}`}</p>` : '';
  if (t.status === 'UNAVAILABLE' && t.chains.length === 0) {
    return head(`<p class="empty"><span class="err">Trust Wallet could not be read.</span> ${esc(t.error ?? 'No reason given')}. No balances are shown.</p>`);
  }
  return head(`${addr}${trustTable(t)}${receivedTable(t.received)}`);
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
    refreshChrome();
    return;
  }
  if (meta) {
    const state = w.status === 'LIVE' ? status('ok', 'Live') : w.status === 'UNAVAILABLE' ? status('bad', 'Unavailable') : status('idle', 'Not set up');
    meta.innerHTML = `${state}<span>Hyperliquid testnet</span><span>read ${esc(new Date(w.fetchedAt).toLocaleTimeString())}</span>`;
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
      ${trustSection(w.trust)}
    </div>`
  );
  refreshChrome();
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
  const meta = $('price-meta');
  const pa = (health?.priceAlerts ?? null) as { pollMs?: number; lastError?: string | null } | null;
  if (meta) meta.textContent = pa?.pollMs ? `${active} active · checked every ${Math.round(pa.pollMs / 1000)} s` : `${active} active`;
  // The watcher's own fault report: alerts cannot fire while the price check is failing.
  const checkFault = pa?.lastError ? `<p class="fault"><span class="err">The last price check failed.</span> ${esc(pa.lastError)}</p>` : '';
  refreshChrome();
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
      <caption>Active alerts and the latest that ended, newest first</caption>
      <thead><tr><th scope="col">Coin</th><th scope="col">Condition</th><th scope="col">Status</th><th scope="col">Fired at</th><th scope="col"><span class="sr-only">Action</span></th></tr></thead>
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
            <th scope="row" class="ledger__coin mono">${esc(a.coin)}</th>
            <td class="ledger__what">${a.direction === 'ABOVE' ? 'Above' : 'Below'} <span class="mono">${usd(a.targetPx)}</span><span class="ledger__sub">set <time class="mono" datetime="${esc(new Date(a.createdAt).toISOString())}">${esc(clockLabel(a.createdAt, now))}</time>${
              a.createdPx !== null ? ` at <span class="mono">${usd(a.createdPx)}</span>` : ''
            }</span></td>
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
    PAPER_LOGGED: 'Paper only, logged',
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

/** "Long $250 ETH", "Paper bet on no · $100", "Pay 50 USDC", "Reply". */
function receiptTitle(r: ExecutionReceipt): string {
  // A payment's coin and notionalUsd are draft placeholders; the amount and asset are on its detail.
  const pay = r.sideLabel === 'PAY' ? (r.trust ?? r.ton) : null;
  if (pay) return `${esc(sideLabel(r.sideLabel))} <span class="mono">${esc(pay.amount)} ${esc(pay.asset)}</span>`;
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
  if (count) count.textContent = receipts.length ? `${plural(receipts.length, 'receipt')} this session` : '';
  refreshChrome();
  if (receipts.length === 0) {
    setHtml(
      'receipts',
      `<p class="empty">Nothing sent yet. A receipt appears here once the server has sent an order, a paper trade, a paper payment or a reply.</p>${resultsHtml()}`
    );
    return;
  }
  setHtml(
    'receipts',
    `<div class="table-wrap"><table class="ledger ledger--receipts">
      <caption>${receipts.length === 1 ? 'The latest receipt' : `Latest ${Math.min(receipts.length, 6)} receipts, newest first`}</caption>
      <thead><tr><th scope="col">Time</th><th scope="col">Action</th><th scope="col">Status</th><th scope="col">Venue and reply</th></tr></thead>
      <tbody>${receipts
        .slice(0, 6)
        .map((r) => {
          const bad = r.status === 'PROTECTION_FAILED' || r.status === 'PROTECTION_FAILED_CLOSED';
          // Paper payments build no wallet link (same test as the glasses' paper receipt).
          const paperPay = r.status === 'PAPER_LOGGED' && Boolean(r.trust || r.ton);
          const venue = r.hl
            ? `Hyperliquid testnet · order <span class="mono">${esc(r.oid ?? 'n/a')}</span> · ${
                r.fillPx !== null ? `filled at <span class="mono">${usd(r.fillPx)}</span>` : 'not filled'
              } · ${explorerLink(r.explorerUrl, explorerRef(r.txHash, r.explorerUrl))}`
            : r.paper
              ? `${polymarketLink(r.paper.url, r.paper.question)} · ${esc(r.paper.side === 'YES' ? 'Yes' : 'No')} at <span class="mono">${esc(r.paper.priceCents)}¢</span> · paper trade, no real bet`
              : r.trust
                ? `${paperPay ? 'Paper Trust Wallet payment' : 'Trust Wallet link ready'} · <span class="mono">${esc(r.trust.amount)} ${esc(r.trust.asset)}</span> on ${esc(r.trust.chainLabel)} to <span class="mono" title="${esc(r.trust.recipientAddress)}">${esc(shortAddress(r.trust.recipientAddress))}</span>${
                    r.trust.recipientSource === 'MESSAGE' ? ' (address from the chat)' : ''
                  } · ${paperPay ? 'logged only, nothing moved' : r.trust.dmDelivered ? 'sent to your Telegram DMs' : 'not sent to your DMs'}`
                : r.ton
                ? paperPay
                  ? `Paper TON payment · <span class="mono">${esc(r.ton.amount)} ${esc(r.ton.asset)}</span> · logged only, nothing moved`
                  : `TON link ready · ${r.ton.dmDelivered ? 'sent to your Telegram DMs' : 'not sent to your DMs'}`
                : 'Telegram only';
          return `<tr class="${bad ? 'is-alert' : ''}">
            <td class="ledger__time"><time class="mono" datetime="${esc(new Date(r.timestamp).toISOString())}">${esc(new Date(r.timestamp).toLocaleTimeString())}</time></td>
            <th scope="row" class="ledger__what">${receiptTitle(r)}${r.demoSignal ? ' <span class="tag tag--demo">Demo</span>' : ''}</th>
            <td class="ledger__status"><span class="tag ${bad ? 'tag--bad' : 'tag--ok'}">${esc(statusLabel(r.status))}</span></td>
            <td class="ledger__detail">
              <p>${venue}</p>
              ${r.ton && !paperPay ? `<p>${tonLinks(r.ton.tonkeeperUrl, r.ton.tonUri)}</p>` : ''}
              ${r.trust && !paperPay ? `<p>${trustLinks(r.trust.trustLink, r.trust.trustUri)}</p>` : ''}
              <p class="ledger__tg">${telegramLine(r)}</p>
              ${r.warnings.length ? `<p class="warn">${esc(r.warnings.join(' · '))}</p>` : ''}
            </td>
          </tr>`;
        })
        .join('')}</tbody>
    </table></div>${resultsHtml()}`
  );
}

/**
 * "How did it go?": the calls the wearer acted on, once the server has graded them on real
 * Hyperliquid candles. Nothing is shown until there is one.
 */
function resultsHtml(): string {
  if (callOutcomes.length === 0) return '';
  return `<div class="subsec">
    ${sub('Results')}
    <div class="table-wrap"><table class="ledger">
      <caption>Calls you acted on, graded by the server on real prices. Newest first</caption>
      <thead><tr><th scope="col">Time</th><th scope="col">Call</th><th scope="col">Move</th><th scope="col">Result</th><th scope="col">Caller record after</th></tr></thead>
      <tbody>${callOutcomes
        .slice(0, 6)
        .map(
          (o) => `<tr>
            <td class="ledger__time"><time class="mono" datetime="${esc(new Date(o.at).toISOString())}">${esc(new Date(o.at).toLocaleTimeString())}</time></td>
            <th scope="row" class="ledger__what">${esc(o.coin)} ${o.direction === 'LONG' ? 'long' : 'short'}<span class="ledger__sub">${esc(o.sender)}</span></th>
            <td class="ledger__status"><span class="mono ${o.movePct > 0 ? 'pos' : o.movePct < 0 ? 'neg' : ''}">${signedPct(o.movePct)}</span> <span class="muted">after <span class="mono">${esc(o.horizonHours)}h</span></span></td>
            <td class="ledger__status"><span class="tag ${o.outcome === 'GREEN' ? 'tag--ok' : 'tag--bad'}">${o.outcome === 'GREEN' ? 'Green' : 'Red'}</span></td>
            <td class="ledger__detail">${esc(o.callerLabel)}</td>
          </tr>`
        )
        .join('')}</tbody>
    </table></div>
  </div>`;
}

/** One list of results, newest first, one row per execution. */
function applyOutcomes(list: unknown): void {
  if (!Array.isArray(list)) return;
  const valid = (list as CallOutcomeEvent[]).filter(
    (o) => o && typeof o.executionId === 'string' && typeof o.coin === 'string' && typeof o.movePct === 'number' && typeof o.at === 'number'
  );
  const seen = new Set<string>();
  callOutcomes = [...valid, ...callOutcomes]
    .filter((o) => (seen.has(o.executionId) ? false : (seen.add(o.executionId), true)))
    .sort((a, b) => b.at - a.at)
    .slice(0, 20);
  renderReceipts();
}

/** GET /api/outcomes. A server from before the endpoint existed answers 404: then there are simply no results. */
async function loadOutcomes(): Promise<void> {
  const r = await api.outcomes();
  if (!r.ok || !r.data) return;
  const list = (r.data as { outcomes?: CallOutcomeEvent[] }).outcomes ?? [];
  applyOutcomes(list);
  // A result from the last few minutes may have been graded while this page was closed.
  const fresh = Date.now() - 10 * 60_000;
  for (const o of [...callOutcomes].reverse()) if (o.at >= fresh) await hud.pushCallOutcome(o);
}

function renderGuardian(): void {
  const open = guardianAlerts.filter((a) => !a.resolved);
  const count = $('guardian-count');
  refreshChrome();
  const g = (health?.integrations as Record<string, Record<string, unknown>> | undefined)?.guardian;
  if (count) count.innerHTML = g ? (g.enabled ? `${status('ok', 'On')}<span>${open.length} open</span>` : status('idle', 'Off, no testnet account')) : '';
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
  if (count) count.textContent = digest?.totalCount ? `${plural(digest.totalCount, 'message')} held back` : '';
  refreshChrome();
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

interface ServiceItem {
  name: string;
  dot: 'ok' | 'warn' | 'bad' | 'idle';
  state: string;
  detail: string;
}

/** The connected services as the server reports them (GET /api/health), or null when it cannot be reached. */
function serviceItems(): ServiceItem[] | null {
  if (!health) return null;
  const i = (health.integrations ?? {}) as Record<string, Record<string, unknown>>;
  const tg = i.telegram ?? {};
  const hl = i.hyperliquid ?? {};
  const pm = i.polymarket ?? {};
  const stt = i.stt ?? {};
  const ton = i.ton ?? {};
  const guardian = i.guardian ?? {};
  const assistant = ((health.assistant ?? i.assistant) ?? {}) as { provider?: string; model?: string | null };
  const tonWallet = ((health.tonWallet ?? i.tonWallet) ?? {}) as { configured?: boolean };
  const trustWallet = ((health.trustWallet ?? i.trustWallet) ?? {}) as {
    configured?: boolean;
    status?: string;
    chains?: Record<string, string>;
    recipientConfigured?: boolean;
    recipientError?: string | null;
  };
  const hlError = hyperliquidError(hl);
  const poly = polymarketStatus(pm);
  const usesModel = assistant.provider === 'CLAUDE' || assistant.provider === 'GROQ' || assistant.provider === 'ZEROG';
  const env = (name: string) => `<code>${name}</code>`;
  return [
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
      dot: hlError ? 'bad' : hl.tradingConfigured && hl.marketDataLive ? 'ok' : hl.tradingConfigured || hl.marketDataLive ? 'warn' : 'idle',
      state: hl.tradingConfigured ? 'Trading on' : 'Trading off',
      detail: `Trading ${hl.tradingConfigured ? '<span class="ok">set up</span>' : '<span class="warn">not set up</span>'} · account ${
        hl.accountAddress ? `<span class="mono">${esc(String(hl.accountAddress).slice(0, 10))}…</span>` : 'none'
      } · prices ${hl.marketDataLive ? '<span class="ok">live</span>' : '<span class="warn">stale</span>'}${hlError ? ` · <span class="err">${esc(hlError)}</span>` : ''}`,
    },
    {
      name: 'Polymarket',
      dot: poly.dot,
      state: poly.state,
      detail: `${
        poly.kind === 'LIVE'
          ? 'Odds <span class="ok">live</span>.'
          : poly.kind === 'IDLE'
            ? `Odds <span class="ok">idle</span>: nothing asked for them lately.${poly.lastOk ? ` Last good read ${esc(poly.lastOk)}.` : ''}`
            : poly.kind === 'ERROR'
              ? 'Odds <span class="err">unavailable</span>.'
              : 'Odds <span class="warn">not live</span>.'
      } Read only: bets are paper trades.${poly.error ? ` <span class="err">${esc(poly.error)}</span>` : ''}`,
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
        ? `Answers questions with ${assistant.provider === 'CLAUDE' ? 'Claude' : assistant.provider === 'ZEROG' ? '0G Compute' : 'Groq'}${assistant.model ? `, model <span class="mono">${esc(assistant.model)}</span>` : ''}. Read only: it cannot place an order.`
        : `Rule-based answers, no language model. For model answers set ${env('ANTHROPIC_API_KEY')} or ${env('GROQ_API_KEY')} on the server.`,
    },
    {
      name: 'TON payments',
      dot: ton.recipientConfigured ? 'ok' : 'idle',
      state: ton.recipientConfigured ? 'Ready' : 'No default recipient',
      detail: ton.recipientConfigured ? 'Default recipient set.' : 'Payments need a recipient in the message, or a default on the server.',
    },
    {
      name: 'TON wallet',
      dot: tonWallet.configured ? 'ok' : 'idle',
      state: tonWallet.configured ? 'Set' : 'Not set',
      detail: tonWallet.configured
        ? 'Your own wallet address is set. Its balance is read for the Wallet view, nothing more.'
        : `No wallet address. Set ${env('GLINT_TON_WALLET_ADDRESS')} on the server to see the balance in the Wallet view.`,
    },
    {
      name: 'Trust Wallet',
      dot: !trustWallet.configured ? 'idle' : trustWallet.status === 'LIVE' ? 'ok' : trustWallet.status === 'PARTIAL' || trustWallet.status === 'NOT_READ' ? 'warn' : 'bad',
      state: !trustWallet.configured ? 'Not set' : trustWallet.status === 'LIVE' ? 'All chains read' : trustWallet.status === 'PARTIAL' ? 'Some chains down' : trustWallet.status === 'NOT_READ' ? 'Not read yet' : 'Unavailable',
      detail: `${
        trustWallet.configured
          ? `Your own address is set. Balances are read from the chains for the Wallet view and the payment check.${
              Object.keys(trustWallet.chains ?? {}).length
                ? ` ${Object.entries(trustWallet.chains ?? {})
                    .map(([c, st]) => `${esc(c)} <span class="${st === 'LIVE' ? 'ok' : 'err'}">${st === 'LIVE' ? 'live' : 'down'}</span>`)
                    .join(' · ')}`
                : ''
            }`
          : `No wallet address. Set ${env('GLINT_TRUST_WALLET_ADDRESS')} (your public 0x address) on the server.`
      } ${trustWallet.recipientError ? `<span class="err">${esc(trustWallet.recipientError)}</span>` : trustWallet.recipientConfigured ? 'Default payee set.' : 'Payments need a 0x address in the message, or a default payee on the server.'}`,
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
}

/** Services view, and the banner over every view when the server cannot be reached. */
function renderHealth(): void {
  const items = serviceItems();
  const meta = $('services-meta');
  if (!health || !items) {
    if (meta) meta.innerHTML = status('bad', 'Not reachable');
    setHtml(
      'banner',
      `<div class="warning" role="alert">
        <svg class="warning__sign" viewBox="0 0 52 46" aria-hidden="true"><path d="M26 3 L49.5 43 H2.5 Z" class="warning__tri" /><path d="M26 16 V30" class="warning__bang" /><circle cx="26" cy="36.5" r="2.6" class="warning__dot" /></svg>
        <div class="warning__body">
          <p class="warning__title">Can’t reach the Glint server${API_BASE ? ` at <span class="mono">${esc(API_BASE)}</span>` : ''}. Nothing can be sent.</p>
          <p class="warning__detail mono">${esc(healthError ?? 'No response')}</p>
        </div>
        <button type="button" class="btn btn--ghost btn--sm warning__action" data-health-refresh>Try again</button>
      </div>`
    );
    setHtml(
      'health',
      `<p class="empty"><span class="err">The server did not answer, so no service state is known.</span> <span class="mono">${esc(healthError ?? 'No response')}</span></p>
       <div class="actions"><button type="button" class="btn btn--ghost btn--sm" data-health-refresh>Try again</button></div>`
    );
    renderStatus(lastSnap);
    renderAsk(lastSnap);
    refreshChrome();
    return;
  }
  setHtml('banner', '');
  if (meta) meta.textContent = 'Refreshed every 20 s';
  const limits = (health.limits ?? {}) as { effective?: Record<string, number>; orderProtection?: Record<string, number> };
  const eff = limits.effective ?? {};
  const prot = limits.orderProtection ?? {};
  const limitRow = (name: string, value: string) => `<tr><th scope="row">${name}</th><td>${value}</td></tr>`;
  setHtml(
    'health',
    `<div class="table-wrap"><table class="ledger ledger--services">
      <caption>As the server reports them</caption>
      <thead><tr><th scope="col">Service</th><th scope="col">State</th><th scope="col">Details</th></tr></thead>
      <tbody>${items
        .map(
          (it) => `<tr>
            <th scope="row" class="ledger__what">${esc(it.name)}</th>
            <td class="ledger__status" data-label="State">${status(it.dot, esc(it.state))}</td>
            <td class="ledger__detail" data-label="Details">${it.detail}</td>
          </tr>`
        )
        .join('')}</tbody>
    </table></div>
    ${sub('Limits')}
    <table class="spec spec--compact">
      <caption class="sr-only">Order limits the server enforces</caption>
      <tbody>
        ${limitRow('Order size', `Up to <span class="mono">${usd(eff.maxNotionalUsd, 0)}</span> per order`)}
        ${limitRow('Leverage', `<span class="mono">${esc(eff.maxLeverage)}×</span> at most`)}
        ${limitRow('Slippage', `<span class="mono">${esc((Number(eff.maxSlippageBps) / 100).toFixed(2))}%</span> at most`)}
        ${limitRow('Protection', `Take-profit <span class="mono">+${esc(prot.takeProfitPct)}%</span>, stop-loss <span class="mono">−${esc(prot.stopLossPct)}%</span>`)}
      </tbody>
    </table>
    <div class="actions"><button type="button" class="btn btn--ghost btn--sm" data-health-refresh>Refresh</button></div>`
  );
  renderStatus(lastSnap);
  renderGuardian();
  renderAsk(lastSnap);
  renderAlerts();
  refreshChrome();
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
             : 'Enter the six digits the Glint bot gave you.'
         }</p>`
  );
  const form = $('pair-form');
  if (form) form.hidden = pairing.paired;
  const unpair = $('btn-unpair');
  if (unpair) unpair.hidden = !pairing.paired;
  renderStatus(lastSnap);
  refreshChrome();
}

/* ---------------------------------- data ---------------------------------- */

async function applyPairing(p: PairingSession | undefined | null): Promise<void> {
  if (!p) return;
  // The server's session belongs to the device that paired (it holds the token). Anywhere else the
  // glasses show NOT PAIRED, matching what the server's safety gate will decide.
  if (!p.paired) api.clearSession();
  pairing = p.paired && !api.hasSession() ? { ...p, paired: false } : p;
  renderPairing();
  // The glasses get the same view: on a device without the session they show NOT PAIRED and their
  // local pre-check blocks, instead of passing locally and being refused by the server.
  await hud.updatePairing(pairing);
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

/** One poll of the fallback loop: the cards, then the guardian alerts. True when the backend answered. */
async function pollWhileStreamDown(): Promise<boolean> {
  const ok = await loadSignals().catch(() => false);
  if (ok) await loadGuardian().catch(() => undefined);
  return ok;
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
      // (Re)connected: resync anything missed while the stream was down: cards, guardian alerts,
      // price alerts and call results (the HUD drops the ones it has already shown).
      void loadSignals();
      void loadGuardian();
      void loadAlerts();
      void loadOutcomes();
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
    case 'call_outcome': {
      // A call the wearer acted on has been graded: the glasses show how it went (or hold it while busy).
      const o = data as CallOutcomeEvent;
      applyOutcomes([o]);
      void hud.pushCallOutcome(o);
      break;
    }
    case 'wallet_received': {
      // A stablecoin balance of the wearer's Trust Wallet went up: the glasses show it (or hold it
      // while busy), and the Wallet view reads the list again.
      const e = data as WalletReceivedEvent;
      void hud.pushWalletReceived(e);
      void loadWallet();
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
  // The compact gesture buttons of the folded rail and strip press the full pad's buttons.
  document.querySelectorAll<HTMLElement>('.dmini__btn[data-press]').forEach((b) =>
    b.addEventListener('click', () => $(b.dataset.press ?? '')?.click())
  );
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
    flash('wallet-msg', 'The wallet frame is on the display.');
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
  // Unpair sits in the Pairing view and in the sidebar's identity card: one handler for both.
  const unpair = async () => {
    const r = await api.unpair();
    if (r.ok && r.data) {
      await applyPairing((r.data as { pairing?: PairingSession }).pairing);
      flash('pair-msg', 'Unpaired.');
    } else {
      flash('pair-msg', `Unpair failed: ${r.error}`, 'err');
      router?.go('pairing');
    }
  };

  // The skip link moves focus to the view; it must not be read as a route.
  $('skip-link')?.addEventListener('click', (e) => {
    e.preventDefault();
    $('main')?.focus();
  });

  // Narrow layouts fold the menu, the typed command and busy mode behind one control.
  $('btn-more-controls')?.addEventListener('click', (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    const open = btn.getAttribute('aria-expanded') !== 'true';
    btn.setAttribute('aria-expanded', String(open));
    $('more-controls')?.classList.toggle('is-open', open);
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
    if (target.closest('[data-health-refresh]')) {
      void loadHealth(true);
      return;
    }
    if (target.closest('[data-unpair]')) {
      void unpair();
      return;
    }
    const home = target.closest<HTMLElement>('[data-home]');
    if (home) {
      const act = home.dataset.home;
      if (act === 'retry') {
        void loadHealth(true).then(() => loadSignals().catch(() => false)).then(() => refreshChrome());
      } else if (act === 'seen-signals') markSeen('signals', newestSignalAt());
      else if (act === 'seen-price-alerts') markSeen('price-alerts', firedAlerts()[0]?.triggeredAt ?? 0);
      else if (act === 'seen-wallet') markSeen('wallet', receivedPayments()[0]?.at ?? 0);
      refreshChrome();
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
    const card = target.closest<HTMLElement>('.signal[data-signal-key]');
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
  placeGesturePad();
  window.matchMedia(PHONE_QUERY).addEventListener('change', placeGesturePad);
  router = startRouter(showView);
  displayPanel = mountDisplayPanel(router.current());
  renderStatus(null);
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
  void loadOutcomes();
  void loadWallet();
  void loadAlerts();
  connectRealtime({
    base: API_BASE,
    onEvent: onStreamEvent,
    onStatus: (s) => {
      realtime = s;
      void hud.setLinkStatus(s);
      renderStatus(lastSnap);
      refreshChrome();
    },
    // Polling fallback while the stream is down: guardian alerts too, they are the urgent ones.
    poll: pollWhileStreamDown,
  });
  setInterval(() => void loadHealth(), 20_000);
  setInterval(() => {
    if (!document.hidden) void loadWallet();
  }, WALLET_SECTION_REFRESH_MS);
}

void bootstrap();
