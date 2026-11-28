/**
 * Glint Telegram Mini App companion (opened from the Glint bot inside Telegram).
 *
 * - Pairing: request an `NNN-NNN` code from the server (the same codes the bot
 *   issues via /pair) and type it on the glasses companion, which verifies it.
 * - Follow / unfollow the chats Glint listens to.
 * - Risk limits (only stricter than $500 / 3x / 35 bps), guardian thresholds,
 *   noise filter, sizing by the caller's record.
 * - Recent executions with Hyperliquid TESTNET explorer links.
 *
 * Every API call sends `Authorization: tma <Telegram.WebApp.initData>`; the
 * server validates it (server/telegram/init_data.ts). No secrets live here.
 */
import {
  isHlTestnetExplorerUrl,
  type FollowChatResponse,
  type MiniAppChat,
  type MiniAppErrorResponse,
  type MiniAppExecution,
  type MiniAppExecutionsResponse,
  type MiniAppPairing,
  type MiniAppSettings,
  type MiniAppStateResponse,
  type RiskCeilings,
  type SaveSettingsResponse,
  type StartPairingResponse,
} from './api_types.ts';
import { GUARDIAN_BOUNDS, RISK_FLOORS, clampMiniAppSettings } from './settings.ts';

// ---------------------------------------------------------------------------
// Minimal typings for https://telegram.org/js/telegram-web-app.js
// ---------------------------------------------------------------------------

interface TelegramThemeParams {
  bg_color?: string;
  text_color?: string;
  hint_color?: string;
  link_color?: string;
  button_color?: string;
  button_text_color?: string;
  secondary_bg_color?: string;
  section_bg_color?: string;
  accent_text_color?: string;
  destructive_text_color?: string;
  subtitle_text_color?: string;
}

interface TelegramMainButton {
  setText(text: string): TelegramMainButton;
  show(): TelegramMainButton;
  hide(): TelegramMainButton;
  enable(): TelegramMainButton;
  disable(): TelegramMainButton;
  showProgress(leaveActive?: boolean): TelegramMainButton;
  hideProgress(): TelegramMainButton;
  onClick(cb: () => void): TelegramMainButton;
  offClick(cb: () => void): TelegramMainButton;
}

interface TelegramHapticFeedback {
  impactOccurred(style: 'light' | 'medium' | 'heavy' | 'rigid' | 'soft'): void;
  notificationOccurred(type: 'error' | 'success' | 'warning'): void;
  selectionChanged(): void;
}

interface TelegramWebApp {
  initData: string;
  initDataUnsafe: { user?: { id: number; first_name: string; username?: string } };
  version: string;
  platform: string;
  colorScheme: 'light' | 'dark';
  themeParams: TelegramThemeParams;
  MainButton: TelegramMainButton;
  HapticFeedback: TelegramHapticFeedback;
  ready(): void;
  expand(): void;
  isVersionAtLeast(version: string): boolean;
  openLink(url: string): void;
  setHeaderColor(color: string): void;
  setBackgroundColor(color: string): void;
  onEvent(event: 'themeChanged', cb: () => void): void;
}

declare global {
  interface Window {
    Telegram?: { WebApp?: TelegramWebApp };
  }
}

// ---------------------------------------------------------------------------
// Telegram helpers
// ---------------------------------------------------------------------------

const tg: TelegramWebApp | null = window.Telegram?.WebApp ?? null;

/** Maps Telegram theme params onto CSS variables (CSS holds Glint fallbacks). */
function applyTheme(webApp: TelegramWebApp): void {
  const p = webApp.themeParams ?? {};
  const map: Array<[string, string | undefined]> = [
    ['--tma-bg', p.bg_color],
    ['--tma-card', p.section_bg_color ?? p.secondary_bg_color],
    ['--tma-text', p.text_color],
    ['--tma-hint', p.hint_color ?? p.subtitle_text_color],
    ['--tma-link', p.link_color],
    ['--tma-accent', p.accent_text_color ?? p.button_color],
    ['--tma-button', p.button_color],
    ['--tma-button-text', p.button_text_color],
    ['--tma-danger', p.destructive_text_color],
  ];
  const root = document.documentElement.style;
  for (const [name, value] of map) {
    if (value) root.setProperty(name, value);
    else root.removeProperty(name);
  }
  document.documentElement.dataset.scheme = webApp.colorScheme ?? 'dark';
}

function haptic(kind: 'success' | 'error' | 'warning' | 'select'): void {
  if (!tg || !tg.isVersionAtLeast('6.1')) return;
  try {
    if (kind === 'select') tg.HapticFeedback.selectionChanged();
    else tg.HapticFeedback.notificationOccurred(kind);
  } catch {
    /* haptics are best-effort */
  }
}

function openExternal(url: string): void {
  if (tg) tg.openLink(url);
  else window.open(url, '_blank', 'noopener');
}

// ---------------------------------------------------------------------------
// API client
// ---------------------------------------------------------------------------

class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function api<T>(path: string, init: { method?: 'GET' | 'POST'; body?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = { Authorization: `tma ${tg?.initData ?? ''}` };
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch(path, {
      method: init.method ?? 'GET',
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    throw new ApiError(0, 'NETWORK', 'Could not reach the Glint server.');
  }
  let payload: unknown = null;
  try {
    payload = await res.json();
  } catch {
    /* non-JSON body */
  }
  if (!res.ok || !payload || (payload as { ok?: unknown }).ok !== true) {
    const err = (payload ?? {}) as Partial<MiniAppErrorResponse>;
    // `{ ok:false, error: CODE, message }`; older servers sent `{ code, error: message }`.
    const code = err.code ?? (err.message !== undefined ? err.error : undefined);
    const message = err.message ?? (err.code !== undefined ? err.error : undefined);
    throw new ApiError(res.status, code ?? `HTTP_${res.status}`, message ?? `Request failed (${res.status}).`);
  }
  return payload as T;
}

/** Human-readable explanation for well-known server error codes. */
function describeError(err: unknown): string {
  if (!(err instanceof ApiError)) return err instanceof Error ? err.message : String(err);
  switch (err.code) {
    case 'BOT_TOKEN_MISSING':
      return 'The Glint server has no TELEGRAM_BOT_TOKEN configured.';
    case 'EXPIRED':
      return 'This session expired. Close and reopen the Mini App from the bot.';
    case 'HASH_MISMATCH':
    case 'INIT_DATA_MISSING':
      return 'Telegram sign-in could not be verified. Reopen the Mini App from the Glint bot.';
    case 'USER_NOT_ALLOWED':
      return 'This Telegram account is not allowed to configure this Glint server.';
    default:
      return `${err.message} (${err.code})`;
  }
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

interface AppState {
  server: MiniAppStateResponse | null;
  saved: MiniAppSettings | null;
  draft: MiniAppSettings | null;
  executions: MiniAppExecution[] | null;
  executionsError: string | null;
  banner: { kind: 'error' | 'info' | 'ok'; text: string } | null;
  busy: boolean;
}

const state: AppState = {
  server: null,
  saved: null,
  draft: null,
  executions: null,
  executionsError: null,
  banner: null,
  busy: false,
};

let pairingPoll: number | null = null;
let countdownTimer: number | null = null;

const root = document.getElementById('miniapp') as HTMLElement;

// ---------------------------------------------------------------------------
// DOM helpers (textContent only: server data is never injected as HTML)
// ---------------------------------------------------------------------------

type Child = Node | string | null | undefined | false;

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<Record<string, string>> & { class?: string } = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined) continue;
    if (key === 'class') el.className = value;
    else el.setAttribute(key, value);
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    el.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return el;
}

function button(label: string, onClick: () => void, cls = 'tma-btn'): HTMLButtonElement {
  const el = h('button', { class: cls, type: 'button' }, label);
  el.addEventListener('click', onClick);
  return el;
}

function card(title: string, ...children: Child[]): HTMLElement {
  return h('section', { class: 'tma-card' }, h('h2', { class: 'tma-card-title' }, title), ...children);
}

function toggle(label: string, checked: boolean, onChange: (value: boolean) => void, hint?: string): HTMLElement {
  const input = h('input', { type: 'checkbox', role: 'switch' });
  input.checked = checked;
  input.addEventListener('change', () => {
    haptic('select');
    onChange(input.checked);
  });
  return h(
    'label',
    { class: 'tma-row tma-toggle' },
    h('span', { class: 'tma-row-text' }, h('span', {}, label), hint ? h('small', { class: 'tma-hint' }, hint) : null),
    input,
    h('span', { class: 'tma-switch', 'aria-hidden': 'true' }),
  );
}

function numberField(opts: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit: string;
  hint?: string;
  onInput: (value: number) => void;
  onCommit: () => number;
}): HTMLElement {
  const input = h('input', {
    type: 'number',
    inputmode: opts.step < 1 ? 'decimal' : 'numeric',
    min: String(opts.min),
    max: String(opts.max),
    step: String(opts.step),
    class: 'tma-number',
  });
  input.value = String(opts.value);
  input.addEventListener('input', () => opts.onInput(Number(input.value)));
  input.addEventListener('change', () => {
    input.value = String(opts.onCommit());
  });
  return h(
    'label',
    { class: 'tma-row' },
    h('span', { class: 'tma-row-text' }, h('span', {}, opts.label), opts.hint ? h('small', { class: 'tma-hint' }, opts.hint) : null),
    h('span', { class: 'tma-input-wrap' }, input, h('span', { class: 'tma-unit' }, opts.unit)),
  );
}

function formatTime(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function formatUsd(n: number): string {
  return `$${n.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
}

// ---------------------------------------------------------------------------
// Settings draft + MainButton
// ---------------------------------------------------------------------------

function isDirty(): boolean {
  return !!state.draft && !!state.saved && JSON.stringify(state.draft) !== JSON.stringify(state.saved);
}

function syncMainButton(): void {
  if (!tg) return;
  if (isDirty() && !state.busy) {
    tg.MainButton.setText('Save settings').enable().show();
  } else if (!state.busy) {
    tg.MainButton.hide();
  }
}

/** Clamp the draft locally (the server clamps again; it is the authority). */
function commitDraft(): MiniAppSettings {
  const ceilings = state.server?.ceilings;
  const base = state.saved ?? undefined;
  const { settings } = clampMiniAppSettings(state.draft, base, ceilings);
  state.draft = settings;
  syncMainButton();
  return settings;
}

function updateDraft(mutate: (draft: MiniAppSettings) => void): void {
  if (!state.draft) return;
  mutate(state.draft);
  syncMainButton();
}

async function saveSettings(): Promise<void> {
  if (!tg || !state.draft || state.busy) return;
  const settings = commitDraft();
  state.busy = true;
  tg.MainButton.showProgress(false).disable();
  try {
    const res = await api<SaveSettingsResponse>('/api/miniapp/settings', { method: 'POST', body: { settings } });
    state.saved = res.settings;
    state.draft = structuredClone(res.settings);
    if (state.server) state.server.settings = res.settings;
    state.banner = res.adjusted.length
      ? { kind: 'info', text: `Saved. The server tightened: ${res.adjusted.join(', ')}.` }
      : { kind: 'ok', text: 'Settings saved.' };
    haptic('success');
  } catch (err) {
    state.banner = { kind: 'error', text: `Save failed: ${describeError(err)}` };
    haptic('error');
  } finally {
    state.busy = false;
    tg.MainButton.hideProgress();
    render();
  }
}

// ---------------------------------------------------------------------------
// Pairing
// ---------------------------------------------------------------------------

function stopPairingTimers(): void {
  if (pairingPoll !== null) window.clearInterval(pairingPoll);
  if (countdownTimer !== null) window.clearInterval(countdownTimer);
  pairingPoll = null;
  countdownTimer = null;
}

async function startPairing(): Promise<void> {
  try {
    const res = await api<StartPairingResponse>('/api/miniapp/pair', { method: 'POST', body: {} });
    if (state.server) state.server.pairing = res.pairing;
    state.banner = null;
    haptic('success');
  } catch (err) {
    state.banner = { kind: 'error', text: `Could not start pairing: ${describeError(err)}` };
    haptic('error');
  }
  render();
}

/** While a code is pending, poll state so the screen flips to PAIRED on its own. */
function ensurePairingPolling(pairing: MiniAppPairing): void {
  stopPairingTimers();
  if (pairing.status !== 'PENDING') return;
  pairingPoll = window.setInterval(async () => {
    try {
      const next = await api<MiniAppStateResponse>('/api/miniapp/state');
      const prev = state.server?.pairing.status;
      if (state.server) {
        state.server.pairing = next.pairing;
        state.server.integrations = next.integrations;
      }
      if (next.pairing.status !== 'PENDING' || prev !== 'PENDING') {
        if (next.pairing.status === 'PAIRED') haptic('success');
        render();
      }
    } catch {
      /* transient; keep polling */
    }
  }, 3000);
  countdownTimer = window.setInterval(() => {
    const el = document.getElementById('pair-countdown');
    if (!el || pairing.codeExpiresAt === null) return;
    const left = Math.max(0, Math.round((pairing.codeExpiresAt - Date.now()) / 1000));
    el.textContent = left > 0 ? `expires in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` : 'expired';
    if (left === 0) {
      stopPairingTimers();
      if (state.server) state.server.pairing = { ...pairing, status: 'UNPAIRED', code: null, codeExpiresAt: null };
      render();
    }
  }, 1000);
}

function renderPairing(pairing: MiniAppPairing): HTMLElement {
  if (pairing.status === 'PAIRED') {
    return card(
      'Glasses pairing',
      h(
        'p',
        { class: 'tma-status tma-status-ok' },
        `Paired${pairing.deviceLabel ? ` with ${pairing.deviceLabel}` : ''}`,
        pairing.pairedAt ? ` · since ${formatTime(pairing.pairedAt)}` : '',
      ),
      button('Pair again', () => void startPairing(), 'tma-btn tma-btn-ghost'),
    );
  }
  if (pairing.status === 'PENDING' && pairing.code) {
    return card(
      'Glasses pairing',
      h('p', { class: 'tma-hint' }, 'Open Glint on your glasses companion and enter this code:'),
      h('p', { class: 'tma-code', 'aria-label': `Pairing code ${pairing.code.split('').join(' ')}` }, pairing.code),
      h('p', { class: 'tma-hint', id: 'pair-countdown' }, 'waiting for glasses…'),
      button('New code', () => void startPairing(), 'tma-btn tma-btn-ghost'),
    );
  }
  return card(
    'Glasses pairing',
    h('p', { class: 'tma-status tma-status-warn' }, 'Not paired'),
    h('p', { class: 'tma-hint' }, 'Get a 6-digit code, then type it on the glasses companion. You can also send /pair to the bot.'),
    button('Get pairing code', () => void startPairing()),
  );
}

// ---------------------------------------------------------------------------
// Chats
// ---------------------------------------------------------------------------

async function setFollow(chat: MiniAppChat, follow: boolean): Promise<void> {
  try {
    const res = await api<FollowChatResponse>('/api/miniapp/follow', {
      method: 'POST',
      body: { chatId: chat.chatId, follow },
    });
    if (state.server) state.server.chats = res.chats;
    state.banner = null;
  } catch (err) {
    state.banner = { kind: 'error', text: `Could not update "${chat.title}": ${describeError(err)}` };
    haptic('error');
  }
  render();
}

function renderChats(chats: MiniAppChat[]): HTMLElement {
  if (chats.length === 0) {
    return card(
      'Chats Glint follows',
      h(
        'p',
        { class: 'tma-hint' },
        'No chats yet. Add the bot to a group (privacy mode off in BotFather) and send a message there; the group will appear here.',
      ),
    );
  }
  return card(
    'Chats Glint follows',
    ...chats.map((chat) =>
      toggle(
        chat.title,
        chat.followed,
        (value) => void setFollow(chat, value),
        `${chat.type}${chat.lastMessageAt ? ` · last message ${formatTime(chat.lastMessageAt)}` : ''}`,
      ),
    ),
  );
}

// ---------------------------------------------------------------------------
// Settings sections
// ---------------------------------------------------------------------------

function renderRisk(draft: MiniAppSettings, ceilings: RiskCeilings): HTMLElement {
  return card(
    'Risk limits',
    h(
      'p',
      { class: 'tma-hint' },
      `Hard ceilings: ${formatUsd(ceilings.maxNotionalUsd)} · ${ceilings.maxLeverage}x · ${ceilings.maxSlippageBps} bps. You can only make these stricter.`,
    ),
    numberField({
      label: 'Max order size',
      value: draft.risk.maxNotionalUsd,
      min: RISK_FLOORS.maxNotionalUsd,
      max: ceilings.maxNotionalUsd,
      step: 1,
      unit: 'USD',
      onInput: (v) => updateDraft((d) => void (d.risk.maxNotionalUsd = v)),
      onCommit: () => commitDraft().risk.maxNotionalUsd,
    }),
    numberField({
      label: 'Max leverage',
      value: draft.risk.maxLeverage,
      min: RISK_FLOORS.maxLeverage,
      max: ceilings.maxLeverage,
      step: 1,
      unit: 'x',
      onInput: (v) => updateDraft((d) => void (d.risk.maxLeverage = v)),
      onCommit: () => commitDraft().risk.maxLeverage,
    }),
    numberField({
      label: 'Max slippage',
      value: draft.risk.maxSlippageBps,
      min: RISK_FLOORS.maxSlippageBps,
      max: ceilings.maxSlippageBps,
      step: 1,
      unit: 'bps',
      onInput: (v) => updateDraft((d) => void (d.risk.maxSlippageBps = v)),
      onCommit: () => commitDraft().risk.maxSlippageBps,
    }),
  );
}

function renderGuardian(draft: MiniAppSettings, alertDmOperatorEnabled: boolean): HTMLElement {
  const g = GUARDIAN_BOUNDS;
  return card(
    'Position guardian',
    toggle(
      'Alert on the glasses',
      draft.guardian.enabled,
      (value) => updateDraft((d) => void (d.guardian.enabled = value)),
      'Warns you near liquidation or at your PnL levels, with one-tap close.',
    ),
    numberField({
      label: 'Liquidation distance',
      hint: 'Alert when price is this close to liquidation',
      value: draft.guardian.liqDistancePct,
      min: g.liqDistancePct.min,
      max: g.liqDistancePct.max,
      step: 0.5,
      unit: '%',
      onInput: (v) => updateDraft((d) => void (d.guardian.liqDistancePct = v)),
      onCommit: () => commitDraft().guardian.liqDistancePct,
    }),
    numberField({
      label: 'Take-profit alert',
      hint: '0 = off',
      value: draft.guardian.takeProfitUsd,
      min: g.takeProfitUsd.min,
      max: g.takeProfitUsd.max,
      step: 1,
      unit: '+USD',
      onInput: (v) => updateDraft((d) => void (d.guardian.takeProfitUsd = v)),
      onCommit: () => commitDraft().guardian.takeProfitUsd,
    }),
    numberField({
      label: 'Stop-loss alert',
      hint: '0 = off',
      value: draft.guardian.stopLossUsd,
      min: g.stopLossUsd.min,
      max: g.stopLossUsd.max,
      step: 1,
      unit: '−USD',
      onInput: (v) => updateDraft((d) => void (d.guardian.stopLossUsd = v)),
      onCommit: () => commitDraft().guardian.stopLossUsd,
    }),
    toggle(
      'Telegram message for urgent alerts',
      draft.alerts?.telegramDm ?? true,
      (value) => updateDraft((d) => void (d.alerts = { telegramDm: value })),
      alertDmOperatorEnabled
        ? 'Also send urgent alerts as a Telegram message, so they reach you when Glint is not open on the glasses.'
        : 'Turned off on the server (GLINT_ALERT_TELEGRAM_DM=0): alerts only show while Glint is open on the glasses.',
    ),
  );
}

function renderNoise(draft: MiniAppSettings): HTMLElement {
  return card(
    'Noise filter',
    toggle(
      'Only actionable messages',
      draft.noiseFilter.enabled,
      (value) => updateDraft((d) => void (d.noiseFilter.enabled = value)),
      'Only messages with a ticker plus a clear direction or urgency reach the glasses. The rest wait in a digest.',
    ),
  );
}

function renderSizing(draft: MiniAppSettings, operatorEnabled: boolean): HTMLElement {
  return card(
    'Order size',
    toggle(
      "Limit size by the caller's record",
      draft.sizing?.byRecord ?? true,
      (value) => updateDraft((d) => void (d.sizing = { byRecord: value })),
      operatorEnabled
        ? 'A risk limit: your full default size only for proven callers, half or a quarter for mixed, weak or unproven ones. An amount you say always wins.'
        : 'Turned off on the server (GLINT_SIZE_BY_RECORD=0): every caller gets your default size.',
    ),
  );
}

// ---------------------------------------------------------------------------
// Executions
// ---------------------------------------------------------------------------

async function loadExecutions(): Promise<void> {
  try {
    const res = await api<MiniAppExecutionsResponse>('/api/miniapp/executions?limit=20');
    state.executions = res.executions;
    state.executionsError = null;
  } catch (err) {
    state.executionsError = describeError(err);
  }
  render();
}

function renderExecution(ex: MiniAppExecution): HTMLElement {
  const ok = ex.status === 'FILLED' || ex.status === 'RESTING';
  const link = isHlTestnetExplorerUrl(ex.explorerUrl)
    ? button('View on Hyperliquid testnet explorer ↗', () => openExternal(ex.explorerUrl as string), 'tma-link')
    : null;
  return h(
    'li',
    { class: 'tma-exec' },
    h(
      'div',
      { class: 'tma-exec-head' },
      h('strong', {}, `${ex.side} ${ex.coin} ${formatUsd(ex.notionalUsd)}`),
      h('span', { class: `tma-pill ${ok ? 'tma-pill-ok' : 'tma-pill-bad'}` }, ex.status),
    ),
    h(
      'small',
      { class: 'tma-hint' },
      [
        formatTime(ex.timestamp),
        ex.fillPx !== null ? `fill ${ex.fillPx}` : null,
        ex.hlOrderId !== null ? `oid ${ex.hlOrderId}` : null,
        ex.telegramReplied ? 'replied in Telegram' : 'no Telegram reply',
      ]
        .filter(Boolean)
        .join(' · '),
    ),
    ex.error ? h('small', { class: 'tma-error-text' }, ex.error) : null,
    link,
  );
}

function renderExecutions(): HTMLElement {
  const refresh = button('Refresh', () => void loadExecutions(), 'tma-btn tma-btn-ghost tma-btn-small');
  let body: HTMLElement;
  if (state.executionsError) body = h('p', { class: 'tma-error-text' }, state.executionsError);
  else if (!state.executions) body = h('p', { class: 'tma-hint' }, 'Loading…');
  else if (state.executions.length === 0) body = h('p', { class: 'tma-hint' }, 'No executions yet. One-tap trades from the glasses appear here.');
  else body = h('ul', { class: 'tma-exec-list' }, ...state.executions.map(renderExecution));
  return card('Recent executions (testnet)', body, refresh);
}

// ---------------------------------------------------------------------------
// Top-level render
// ---------------------------------------------------------------------------

function renderHeader(s: MiniAppStateResponse): HTMLElement {
  const badges = h(
    'div',
    { class: 'tma-badges' },
    h('span', { class: 'tma-pill tma-pill-ok' }, 'HL TESTNET'),
    h(
      'span',
      { class: `tma-pill ${s.integrations.hyperliquidAgent ? 'tma-pill-ok' : 'tma-pill-bad'}` },
      s.integrations.hyperliquidAgent ? 'agent key set' : 'no agent key',
    ),
    h(
      'span',
      { class: `tma-pill ${s.integrations.telegramBot ? 'tma-pill-ok' : 'tma-pill-bad'}` },
      s.integrations.telegramBot ? 'bot live' : 'bot offline',
    ),
  );
  return h(
    'header',
    { class: 'tma-header' },
    h('div', { class: 'tma-brand' }, h('span', { class: 'tma-dot' }), h('span', {}, 'GLINT')),
    h('p', { class: 'tma-hint' }, `Hi ${s.user.firstName}${s.user.username ? ` (@${s.user.username})` : ''}`),
    badges,
  );
}

function render(): void {
  const s = state.server;
  if (!s || !state.draft) return;
  const banner = state.banner ? h('div', { class: `tma-banner tma-banner-${state.banner.kind}`, role: 'status' }, state.banner.text) : null;
  root.replaceChildren(
    renderHeader(s),
    banner ?? '',
    renderPairing(s.pairing),
    renderChats(s.chats),
    renderRisk(state.draft, s.ceilings),
    renderGuardian(state.draft, s.alertDmOperatorEnabled !== false),
    renderNoise(state.draft),
    renderSizing(state.draft, s.sizingOperatorEnabled !== false),
    renderExecutions(),
    h('p', { class: 'tma-footer tma-hint' }, 'Glint trades on Hyperliquid TESTNET only. The safety gate re-checks every order on the server.'),
  );
  ensurePairingPolling(s.pairing);
  syncMainButton();
}

function renderOutsideTelegram(reason: 'no-sdk' | 'no-init-data'): void {
  root.replaceChildren(
    h(
      'section',
      { class: 'tma-card tma-gate' },
      h('div', { class: 'tma-brand' }, h('span', { class: 'tma-dot' }), h('span', {}, 'GLINT')),
      h('h1', {}, 'Open this from the Glint bot in Telegram'),
      h(
        'p',
        { class: 'tma-hint' },
        reason === 'no-sdk'
          ? 'The Telegram Mini App script did not load. Open the Glint bot in Telegram and tap its menu button.'
          : 'This page is a Telegram Mini App. It needs the sign-in data Telegram provides, so it only works when opened from the Glint bot’s menu button or an "Open" button in the chat.',
      ),
    ),
  );
  // Outside Telegram, link to the bot itself (its username comes from the server's public health).
  void fetch('/api/health')
    .then((r) => (r.ok ? r.json() : null))
    .then((j: { integrations?: { telegram?: { botUsername?: string | null } } } | null) => {
      const bot = j?.integrations?.telegram?.botUsername;
      if (!bot || !/^[A-Za-z0-9_]{5,32}$/.test(bot)) return;
      root.querySelector('.tma-gate')?.append(
        h('a', { class: 'tma-btn', href: `https://t.me/${bot}`, target: '_blank', rel: 'noopener' }, `Open @${bot} in Telegram`),
      );
    })
    .catch(() => undefined);
}

function renderFatal(message: string): void {
  root.replaceChildren(
    h(
      'section',
      { class: 'tma-card tma-gate' },
      h('div', { class: 'tma-brand' }, h('span', { class: 'tma-dot' }), h('span', {}, 'GLINT')),
      h('h1', {}, 'Could not load Glint'),
      h('p', { class: 'tma-error-text' }, message),
      button('Retry', () => void boot()),
    ),
  );
}

async function boot(): Promise<void> {
  if (!tg) return renderOutsideTelegram('no-sdk');
  if (!tg.initData) return renderOutsideTelegram('no-init-data');
  try {
    const s = await api<MiniAppStateResponse>('/api/miniapp/state');
    state.server = s;
    state.saved = structuredClone(s.settings);
    state.draft = structuredClone(s.settings);
    render();
    void loadExecutions();
  } catch (err) {
    renderFatal(describeError(err));
  }
}

function init(): void {
  if (tg) {
    tg.ready();
    tg.expand();
    applyTheme(tg);
    tg.onEvent('themeChanged', () => applyTheme(tg));
    if (tg.isVersionAtLeast('6.1')) {
      try {
        tg.setHeaderColor('bg_color');
      } catch {
        /* cosmetic */
      }
    }
    tg.MainButton.onClick(() => void saveSettings());
  }
  void boot();
}

init();
