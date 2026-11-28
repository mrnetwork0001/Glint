/**
 * Client for the Glint backend (server/app.ts). The glasses app only ever talks to its own
 * backend; the backend talks to Hyperliquid, Polymarket, Telegram, toncenter and the speech /
 * language model providers.
 *
 * Base URL: '' (same origin, e.g. the Vite dev server proxy) unless VITE_GLINT_API_BASE is set at
 * build time. If you set it, add that origin to app.json's network whitelist (the bundle names it).
 *
 * Every mapping below is deliberately pessimistic: anything that is not a clear success from the
 * server becomes NOT_EXECUTED (definitely nothing happened) or UNKNOWN (it may have happened).
 */
import type {
  AskOutcome,
  AssistFailure,
  CloseOutcome,
  ExecuteOutcome,
  ExecuteRequest,
  PreviewOutcome,
  PriceAlertOutcome,
  ThreadOutcome,
  TranscribeOutcome,
  WalletOutcome,
} from './glint_hud.ts';
import type { ExecutionReceipt, SafetyGateEvaluation, SmartDraft } from '../types/glint.ts';
import type { AskAnswer, PriceAlert, ThreadAssist, WalletView } from '../types/glint_plus.ts';
import { draftFingerprint } from '../domain/draft_fingerprint.ts';

export type NetworkState = 'OK' | 'UNREACHABLE' | 'TIMEOUT';

export interface ApiResult<T = Record<string, unknown>> {
  /** HTTP 2xx and the body did not say ok:false. */
  ok: boolean;
  /** HTTP status, 0 when no response arrived. */
  status: number;
  data: T | null;
  /** Server error code (`error` field), or BACKEND_UNREACHABLE / TIMEOUT / HTTP_<status>. */
  error: string;
  message: string;
  network: NetworkState;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export const DEFAULT_TIMEOUT_MS = 10_000;
/** Execute waits for the exchange, the fill-hash lookup and the Telegram reply. */
export const EXECUTE_TIMEOUT_MS = 25_000;
export const TRANSCRIBE_TIMEOUT_MS = 20_000;
/** Ask and thread summary wait for a language model with a tool loop (the server gives up at ~12-15 s). */
export const ASSIST_TIMEOUT_MS = 20_000;

/** Codes that a 5xx can carry while it is still certain that nothing was executed. */
const DEFINITE_5XX = new Set(['HL_NOT_CONFIGURED', 'HL_MARK_UNAVAILABLE', 'TELEGRAM_REPLY_FAILED', 'STT_NOT_CONFIGURED', 'TON_PRICE_UNAVAILABLE']);

export interface ExecuteBody {
  signalId: string;
  draftId: 1 | 2 | 3 | 'voice';
  voiceTranscript?: string;
  /** Fingerprint of the draft the wearer confirmed; the server refuses (409) if its rebuild differs. */
  draftFingerprint?: string;
}

/**
 * The only fields the server reads. `draft` (the one shown on the gate screen) is sent as its
 * fingerprint, never as prices or sizes.
 */
export function executeBody(
  req: Pick<ExecuteRequest, 'signalId' | 'draftId' | 'voiceTranscript'> & { draft?: SmartDraft },
  withFingerprint = false
): ExecuteBody {
  const body: ExecuteBody = { signalId: req.signalId, draftId: req.draftId };
  if (req.draftId === 'voice' && req.voiceTranscript) body.voiceTranscript = req.voiceTranscript;
  if (withFingerprint && req.draft) body.draftFingerprint = draftFingerprint(req.draft);
  return body;
}

/** Where the device session token from POST /api/pair is kept (WebView localStorage when available). */
export interface TokenStore {
  get(): string | null;
  set(token: string | null): void;
}

const TOKEN_KEY = 'glint.sessionToken';

export function defaultTokenStore(): TokenStore {
  let mem: string | null = null;
  const ls = (() => {
    try {
      return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined' ? window.localStorage : null;
    } catch {
      return null;
    }
  })();
  return {
    get: () => {
      try {
        return ls?.getItem(TOKEN_KEY) ?? mem;
      } catch {
        return mem;
      }
    },
    set: (t) => {
      mem = t;
      try {
        if (t) ls?.setItem(TOKEN_KEY, t);
        else ls?.removeItem(TOKEN_KEY);
      } catch {
        // memory only
      }
    },
  };
}

/** Concatenates PCM chunks and base64-encodes them (no Buffer: works in the WebView). */
export function pcmChunksToBase64(chunks: readonly Uint8Array[]): string {
  let binary = '';
  for (const c of chunks) {
    for (let i = 0; i < c.length; i += 0x8000) {
      binary += String.fromCharCode(...c.subarray(i, i + 0x8000));
    }
  }
  return btoa(binary);
}

export function createGlintApi(opts: { base?: string; fetchImpl?: FetchLike; tokenStore?: TokenStore } = {}) {
  const base = (opts.base ?? '').replace(/\/+$/, '');
  const fetchImpl: FetchLike = opts.fetchImpl ?? ((input, init) => fetch(input, init));
  const tokens: TokenStore = opts.tokenStore ?? defaultTokenStore();

  async function request<T = Record<string, unknown>>(
    path: string,
    init: { method?: string; body?: unknown } = {},
    timeoutMs = DEFAULT_TIMEOUT_MS
  ): Promise<ApiResult<T>> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let res: Response;
    const headers: Record<string, string> = {};
    if (init.body !== undefined) headers['Content-Type'] = 'application/json';
    const token = tokens.get();
    if (token) headers.Authorization = `Bearer ${token}`;
    try {
      res = await fetchImpl(`${base}${path}`, {
        method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
        headers: Object.keys(headers).length ? headers : undefined,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: ctrl.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      const aborted = ctrl.signal.aborted || (err as Error)?.name === 'AbortError';
      return {
        ok: false,
        status: 0,
        data: null,
        error: aborted ? 'TIMEOUT' : 'BACKEND_UNREACHABLE',
        message: aborted ? `No response from the Glint backend within ${Math.round(timeoutMs / 1000)}s` : 'Could not reach the Glint backend',
        network: aborted ? 'TIMEOUT' : 'UNREACHABLE',
      };
    }
    let data: T | null = null;
    try {
      data = (await res.json()) as T;
    } catch (err) {
      clearTimeout(timer);
      if (ctrl.signal.aborted) {
        return { ok: false, status: res.status, data: null, error: 'TIMEOUT', message: 'Response body timed out', network: 'TIMEOUT' };
      }
      data = null;
    }
    clearTimeout(timer);
    const body = (data ?? {}) as Record<string, unknown>;
    const ok = res.ok && body.ok !== false;
    const errCode =
      typeof body.error === 'string' ? body.error : typeof body.code === 'string' ? body.code : ok ? '' : `HTTP_${res.status}`;
    const message =
      typeof body.message === 'string'
        ? body.message
        : typeof body.error === 'string' && typeof body.code === 'string'
          ? body.error
          : ok
            ? ''
            : `HTTP ${res.status}`;
    // The server forgot this device (unpaired, re-paired elsewhere, restarted): drop the token.
    if (res.status === 401 && (errCode === 'SESSION_INVALID' || errCode === 'SESSION_REQUIRED')) tokens.set(null);
    return { ok, status: res.status, data, error: ok ? '' : errCode, message, network: 'OK' };
  }

  async function pair(code: string) {
    const r = await request('/api/pair', { body: { code } });
    const t = (r.data as { sessionToken?: unknown } | null)?.sessionToken;
    if (r.ok && typeof t === 'string' && t) tokens.set(t);
    return r;
  }

  async function unpair() {
    const r = await request('/api/pair', { method: 'DELETE' });
    if (r.ok || r.status === 401) tokens.set(null);
    return r;
  }

  /** Checks a stored token against the server (GET /api/pair -> sessionValid). */
  async function getPair() {
    const r = await request('/api/pair');
    if (r.ok && (r.data as { sessionValid?: unknown } | null)?.sessionValid === false) tokens.set(null);
    return r;
  }

  return {
    base,
    request,
    /** True when this device holds a session token from POST /api/pair. */
    hasSession: () => Boolean(tokens.get()),
    clearSession: () => tokens.set(null),
    health: (probe = false) => request(`/api/health${probe ? '?probe=1' : ''}`),
    signals: (refresh = false) => request(`/api/signals${refresh ? '' : '?refresh=0'}`),
    executions: () => request('/api/executions'),
    guardian: () => request('/api/guardian'),
    getPair,
    pair,
    unpair,
    inject: (body: { rawText: string; senderHandle?: string; chatTitle?: string }) =>
      request('/api/signals/inject', { body }),
    preview: (req: ExecuteRequest) => request('/api/execute/preview', { body: executeBody(req) }),
    execute: (req: ExecuteRequest) => request('/api/execute', { body: executeBody(req, true) }, EXECUTE_TIMEOUT_MS),
    transcribe: (chunks: readonly Uint8Array[], sampleRate = 16_000) =>
      request('/api/voice/transcribe', { body: { pcmBase64: pcmChunksToBase64(chunks), sampleRate } }, TRANSCRIBE_TIMEOUT_MS),
    closePosition: (coin: string, fraction: number) =>
      request('/api/positions/close', { body: { coin, fraction } }, EXECUTE_TIMEOUT_MS),
    guardianClose: (alertId: string) => request('/api/guardian/close', { body: { alertId } }, EXECUTE_TIMEOUT_MS),
    /** Wallet glance (read-only). Upstream failures come back inside `wallet.status`, not as an HTTP error. */
    wallet: () => request('/api/wallet'),
    /** Read-only question for the assistant; `signalId` is the signal on screen, if any. */
    ask: (question: string, signalId: string | null = null) =>
      request('/api/ask', { body: signalId ? { question, signalId } : { question } }, ASSIST_TIMEOUT_MS),
    threadAssist: (signalId: string) => request('/api/assist/thread', { body: { signalId } }, ASSIST_TIMEOUT_MS),
    /** Graded calls the wearer acted on, newest first: `{ outcomes: CallOutcomeEvent[] }`. */
    outcomes: () => request('/api/outcomes'),
    listAlerts: () => request('/api/alerts'),
    /** The server parses the spoken / typed text; `signalId` gives the default coin ("notify me at 1,700"). */
    createAlert: (text: string, signalId: string | null = null) =>
      request('/api/alerts', { body: signalId ? { text, signalId } : { text } }),
    cancelAlert: (id: string) => request(`/api/alerts/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  };
}

export type GlintApi = ReturnType<typeof createGlintApi>;

function failureFrom(r: ApiResult<unknown>): { kind: 'NOT_EXECUTED' | 'UNKNOWN'; error: string; message: string } {
  if (r.network === 'UNREACHABLE') return { kind: 'NOT_EXECUTED', error: 'BACKEND_UNREACHABLE', message: r.message };
  if (r.network === 'TIMEOUT') return { kind: 'UNKNOWN', error: 'TIMEOUT', message: r.message };
  if (r.error === 'HL_REQUEST_FAILED') return { kind: 'UNKNOWN', error: r.error, message: r.message || 'Order outcome unknown' };
  if (r.status >= 500 && !DEFINITE_5XX.has(r.error)) {
    return { kind: 'UNKNOWN', error: r.error || `HTTP_${r.status}`, message: r.message || 'Server error' };
  }
  return { kind: 'NOT_EXECUTED', error: r.error || `HTTP_${r.status}`, message: r.message };
}

export function toExecuteOutcome(r: ApiResult<unknown>): ExecuteOutcome {
  const receipt = (r.data as { receipt?: ExecutionReceipt } | null)?.receipt;
  if (r.ok && receipt && typeof receipt.executionId === 'string') return { kind: 'RECEIPT', receipt };
  if (r.ok) return { kind: 'UNKNOWN', error: 'BAD_RESPONSE', message: 'Server answered without a receipt' };
  return failureFrom(r);
}

export function toCloseOutcome(r: ApiResult<unknown>, fallbackCoin: string, fallbackFraction: number): CloseOutcome {
  if (r.ok && r.data) {
    const d = r.data as Record<string, unknown>;
    return {
      kind: 'CLOSED',
      result: {
        coin: typeof d.coin === 'string' ? d.coin : fallbackCoin,
        fraction: typeof d.fraction === 'number' ? d.fraction : fallbackFraction,
        oid: typeof d.oid === 'string' ? d.oid : d.oid != null ? String(d.oid) : null,
        explorerUrl: typeof d.explorerUrl === 'string' ? d.explorerUrl : null,
        txHash: typeof d.txHash === 'string' ? d.txHash : null,
        fillPx: typeof d.fillPx === 'number' ? d.fillPx : null,
      },
    };
  }
  return failureFrom(r);
}

export function toPreviewOutcome(r: ApiResult<unknown>): PreviewOutcome {
  const d = r.data as
    | { safety?: SafetyGateEvaluation; draft?: SmartDraft; serverMarkPx?: number | null; hlConfigured?: boolean; telegramReply?: { available: boolean; reason?: string } }
    | null;
  if (r.ok && d?.safety && d.draft) {
    return {
      ok: true,
      preview: {
        safety: d.safety,
        draft: d.draft,
        serverMarkPx: d.serverMarkPx ?? null,
        hlConfigured: Boolean(d.hlConfigured),
        telegramReply: d.telegramReply ?? { available: false, reason: 'UNKNOWN' },
      },
    };
  }
  if (r.network !== 'OK') return { ok: false, error: r.error, message: r.message, unreachable: true };
  return { ok: false, error: r.error || 'BAD_RESPONSE', message: r.message, unreachable: false };
}

export function toTranscribeOutcome(r: ApiResult<unknown>): TranscribeOutcome {
  const d = (r.data ?? {}) as { transcript?: string; text?: string; engine?: string; ms?: number };
  const text = (d.transcript ?? d.text ?? '').trim();
  if (r.ok && text) return { ok: true, text, engine: d.engine ?? 'unknown', ms: d.ms ?? 0 };
  if (r.ok) return { ok: false, error: 'STT_EMPTY_TRANSCRIPT', message: 'Speech-to-text returned no text' };
  return { ok: false, error: r.error || 'STT_FAILED', message: r.message };
}

/* ------------------------- wallet, assistant, alerts ----------------------- */

/** A read failed or the server said no: its code and message, never a made-up value. */
function assistFailure(r: ApiResult<unknown>, fallbackError: string, fallbackMessage: string): AssistFailure {
  return { ok: false, error: r.error || fallbackError, message: r.message || fallbackMessage };
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === 'string');
}

function isPriceAlert(v: unknown): v is PriceAlert {
  const a = v as Partial<PriceAlert> | null;
  return Boolean(a) && typeof a!.id === 'string' && typeof a!.coin === 'string' && typeof a!.targetPx === 'number' && typeof a!.hudLine === 'string';
}

export function toWalletOutcome(r: ApiResult<unknown>): WalletOutcome {
  const w = (r.data as { wallet?: WalletView } | null)?.wallet;
  if (r.ok && w && typeof w.headerLine === 'string' && isStringArray(w.hudLines) && Array.isArray(w.positions)) return { ok: true, wallet: w };
  if (r.ok) return { ok: false, error: 'BAD_RESPONSE', message: 'Server answered without a wallet' };
  return assistFailure(r, 'WALLET_FAILED', 'The wallet could not be loaded');
}

export function toAskOutcome(r: ApiResult<unknown>): AskOutcome {
  const a = (r.data as { answer?: AskAnswer } | null)?.answer;
  if (r.ok && a && isStringArray(a.lines) && a.lines.length > 0 && typeof a.source === 'string') return { ok: true, answer: a };
  if (r.ok) return { ok: false, error: 'BAD_RESPONSE', message: 'Server answered without an answer' };
  return assistFailure(r, 'ASK_FAILED', 'The assistant did not answer');
}

export function toThreadOutcome(r: ApiResult<unknown>): ThreadOutcome {
  const t = (r.data as { thread?: ThreadAssist } | null)?.thread;
  if (r.ok && t && typeof t.summary === 'string' && isStringArray(t.replies) && t.replies.length > 0 && typeof t.source === 'string') {
    return { ok: true, thread: t };
  }
  if (r.ok) return { ok: false, error: 'BAD_RESPONSE', message: 'Server answered without a thread summary' };
  return assistFailure(r, 'THREAD_FAILED', 'The chat could not be summarized');
}

/** Result of creating or cancelling one price alert. */
export function toPriceAlertOutcome(r: ApiResult<unknown>): PriceAlertOutcome {
  const a = (r.data as { alert?: unknown } | null)?.alert;
  if (r.ok && isPriceAlert(a)) return { ok: true, alert: a };
  if (r.ok) return { ok: false, error: 'BAD_RESPONSE', message: 'Server answered without an alert' };
  return assistFailure(r, 'ALERT_FAILED', 'The price alert request failed');
}

export type PriceAlertListOutcome = { ok: true; alerts: PriceAlert[] } | AssistFailure;

export function toPriceAlertListOutcome(r: ApiResult<unknown>): PriceAlertListOutcome {
  const list = (r.data as { alerts?: unknown } | null)?.alerts;
  if (r.ok && Array.isArray(list)) return { ok: true, alerts: list.filter(isPriceAlert) };
  if (r.ok) return { ok: false, error: 'BAD_RESPONSE', message: 'Server answered without an alert list' };
  return assistFailure(r, 'ALERTS_FAILED', 'The price alerts could not be loaded');
}

/* ------------------------------- realtime -------------------------------- */

export type RealtimeStatus = 'CONNECTING' | 'LIVE' | 'RECONNECTING' | 'POLLING' | 'OFFLINE';

export interface RealtimeOptions {
  base?: string;
  /** Named SSE events from /api/stream (data already JSON-parsed). */
  onEvent: (event: string, data: unknown) => void;
  onStatus: (status: RealtimeStatus) => void;
  /** Polls the server (signals, guardian alerts) while the stream is down. Resolve true when the backend answered. */
  poll: () => Promise<boolean>;
  pollMs?: number;
  /** Injectable for tests. */
  eventSourceCtor?: typeof EventSource;
}

/**
 * `price_alert` = a PriceAlertEvent (an alert fired); `alerts` = `{ alerts: PriceAlert[] }` after any
 * change of the list; `call_outcome` = a CallOutcomeEvent (a call the wearer acted on was graded);
 * `wallet_received` = a WalletReceivedEvent (a stablecoin balance of the wearer's Trust Wallet went up).
 */
export const STREAM_EVENTS = [
  'hello',
  'signal',
  'digest',
  'execution',
  'guardian',
  'position_closed',
  'pairing',
  'price_alert',
  'alerts',
  'call_outcome',
  'wallet_received',
] as const;

/** First wait before a stream the browser gave up on is opened again; doubles up to the maximum. */
export const REALTIME_RETRY_MIN_MS = 2_000;
export const REALTIME_RETRY_MAX_MS = 30_000;
/** EventSource.CLOSED: the browser will not retry by itself (e.g. the dev proxy answered 500). */
const ES_CLOSED = 2;

/**
 * Subscribes to the server's Server-Sent Events stream. While it is down (EventSource retries every
 * 3 s), `poll` runs so new Telegram messages and alerts still reach the glasses. When the browser
 * gives up on the stream for good (readyState CLOSED, e.g. a 500 from the proxy while the backend
 * restarts), a new EventSource is opened after 2 s, doubling to 30 s, back to 2 s after a `hello`.
 */
export function connectRealtime(opts: RealtimeOptions): { close(): void } {
  const pollMs = opts.pollMs ?? 4_000;
  const Ctor = opts.eventSourceCtor ?? (typeof EventSource !== 'undefined' ? EventSource : undefined);
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retryMs = REALTIME_RETRY_MIN_MS;
  let es: EventSource | null = null;
  let closed = false;
  let status: RealtimeStatus = 'CONNECTING';
  const setStatus = (s: RealtimeStatus) => {
    if (s !== status) {
      status = s;
      opts.onStatus(s);
    }
  };
  const pollOnce = async () => {
    const ok = await opts.poll().catch(() => false);
    if (closed || status === 'LIVE') return;
    setStatus(ok ? 'POLLING' : 'OFFLINE');
  };
  const startPolling = () => {
    if (pollTimer || closed) return;
    void pollOnce();
    pollTimer = setInterval(() => void pollOnce(), pollMs);
  };
  const stopPolling = () => {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
  };

  opts.onStatus(status);
  if (!Ctor) {
    startPolling();
    return { close: () => { closed = true; stopPolling(); } };
  }
  const url = `${(opts.base ?? '').replace(/\/+$/, '')}/api/stream`;
  const open = () => {
    if (closed) return;
    const source = new Ctor(url);
    es = source;
    for (const name of STREAM_EVENTS) {
      source.addEventListener(name, (ev) => {
        if (closed || es !== source) return;
        if (name === 'hello') {
          retryMs = REALTIME_RETRY_MIN_MS;
          setStatus('LIVE');
          stopPolling();
        }
        try {
          opts.onEvent(name, JSON.parse((ev as MessageEvent).data as string));
        } catch {
          // ignore malformed event
        }
      });
    }
    source.onerror = () => {
      if (closed || es !== source) return;
      if (status === 'LIVE' || status === 'CONNECTING') setStatus('RECONNECTING');
      startPolling();
      if (source.readyState !== ES_CLOSED || retryTimer !== null) return;
      // The browser gave up on this stream: open a new one later, with backoff.
      source.close();
      es = null;
      const delay = retryMs;
      retryMs = Math.min(retryMs * 2, REALTIME_RETRY_MAX_MS);
      retryTimer = setTimeout(() => {
        retryTimer = null;
        open();
      }, delay);
    };
  };
  open();
  return {
    close: () => {
      closed = true;
      stopPolling();
      if (retryTimer !== null) clearTimeout(retryTimer);
      retryTimer = null;
      es?.close();
      es = null;
    },
  };
}
