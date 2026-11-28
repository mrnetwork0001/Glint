/**
 * Minimal, dependency-free Telegram Bot API client for Glint (server-only).
 *
 *  - Long polling via getUpdates (offset handling, ~25 s server-side timeout,
 *    AbortController-based stop(), exponential backoff, honours 429 retry_after).
 *    The loop never throws: every failure is caught and reported via status/onError.
 *  - Emits plain-text messages from followed chats through `onMessage`.
 *  - Commands: /start, /help, /pair, /follow, /unfollow, /status, and for everyone in a
 *    followed chat the read-only /record and /leaderboard (graded caller records of that chat).
 *  - sendReply() threads replies under the original message with reply_parameters.
 *
 * Telegram setup the operator must do (cannot be done from code):
 *  - Add the bot to the group.
 *  - In @BotFather: /setprivacy -> Disable (or make the bot a group admin),
 *    otherwise the bot only receives /commands and replies to itself.
 *    getMe().canReadAllGroupMessages reports the privacy-mode state.
 *  - No webhook may be set on the token (getUpdates returns 409 while one is);
 *    call deleteWebhook() once if needed.
 *
 * The token is read from TELEGRAM_BOT_TOKEN by `TelegramBot.fromEnv()` and is
 * never logged or included in error messages.
 */

import {
  PairingManager,
  telegramHandleOf,
  type TelegramIdentity,
} from './pairing.ts';
import https from 'node:https';
import { parseAllowedUserIds } from './init_data.ts';
import {
  formatCallerRecord,
  formatLeaderboard,
  formatTrackRecordLabel,
  lookupSenderKey,
  normalizeSenderHandle,
  senderKey,
  senderLabel,
  type ChatRecords,
  type SenderSummary,
} from '../../src/domain/track_record.ts';

/* ------------------------------------------------------------------------ */
/* Telegram wire types (subset)                                             */
/* ------------------------------------------------------------------------ */

export interface TgUser {
  id: number;
  is_bot: boolean;
  first_name: string;
  last_name?: string;
  username?: string;
  can_read_all_group_messages?: boolean;
}

export interface TgChat {
  id: number;
  type: 'private' | 'group' | 'supergroup' | 'channel';
  title?: string;
  username?: string;
  first_name?: string;
  last_name?: string;
}

export interface TgMessageEntity {
  type: string;
  offset: number;
  length: number;
}

export interface TgMessage {
  message_id: number;
  from?: TgUser;
  sender_chat?: TgChat;
  chat: TgChat;
  date: number;
  text?: string;
  caption?: string;
  entities?: TgMessageEntity[];
  /** The message this one replies to (one level deep, as Telegram sends it). */
  reply_to_message?: TgMessage;
  /** Forum topics: the topic id, and whether the message was sent inside a topic. */
  message_thread_id?: number;
  is_topic_message?: boolean;
  /** Present on the service message that opens a forum topic. */
  forum_topic_created?: unknown;
}

export interface TgUpdate {
  update_id: number;
  message?: TgMessage;
  channel_post?: TgMessage;
}

interface TgResponse<T> {
  ok: boolean;
  result?: T;
  description?: string;
  error_code?: number;
  parameters?: { retry_after?: number; migrate_to_chat_id?: number };
}

/* ------------------------------------------------------------------------ */
/* Public types                                                             */
/* ------------------------------------------------------------------------ */

/** A message the bot saw in a followed chat, normalized for Glint. */
export interface IncomingTelegramMessage {
  /** Telegram chat id as a string (e.g. "-1002198471020"). */
  chatId: string;
  chatTitle: string;
  chatType: TgChat['type'];
  messageId: number;
  /** Username without "@", or null. */
  fromUsername: string | null;
  fromUserId: number | null;
  fromDisplayName: string;
  /** "@username" when available, else display name / channel title (never starting with "@"). */
  senderHandle: string;
  /** Identity the track record keys calls by: "id:<user id>", or "id:<chat id>" for a channel post. */
  senderId: string;
  fromIsBot: boolean;
  /** Message text, or media caption. */
  text: string;
  /** Unix seconds, as sent by Telegram. */
  date: number;
}

export interface BotIdentity {
  id: number;
  username: string;
  firstName: string;
  /** false = BotFather privacy mode is ON (bot only sees commands in groups unless admin). */
  canReadAllGroupMessages: boolean;
}

export type SendResult =
  | { ok: true; messageId: number; chatId: string; date: number }
  | { ok: false; error: string; errorCode: number | null };

export type BotState = 'idle' | 'polling' | 'backoff' | 'stopped' | 'unauthorized';

export interface BotStatus {
  state: BotState;
  running: boolean;
  bot: BotIdentity | null;
  /** Next getUpdates offset. */
  offset: number;
  lastPollOkAt: number | null;
  lastError: string | null;
  consecutiveErrors: number;
  updatesProcessed: number;
  messagesEmitted: number;
  followedChatIds: string[];
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * Read-only source of graded caller records for /record and /leaderboard. The bot always passes
 * the id of the chat the command was sent in, and the provider must answer from calls recorded
 * for that chat only. It has no method that places an order, pairs or changes anything.
 */
export interface ChatRecordProvider {
  getChatRecords(chatId: string): Promise<ChatRecords>;
}

/** /record and /leaderboard together: at most one reply per chat in this many ms. */
export const RECORD_REPLY_COOLDOWN_MS = 10_000;

export interface TelegramBotOptions {
  token: string;
  /** Called for each non-command text message from a followed chat. Errors are caught. */
  onMessage?: (msg: IncomingTelegramMessage) => void | Promise<void>;
  /** Called on every polling/handler error (already redacted). */
  onError?: (err: Error) => void;
  /** Called after /follow or /unfollow changes the list (e.g. to persist it). */
  onFollowChange?: (chatIds: string[]) => void;
  /** Shared pairing manager (the server's /api/pair handler verifies against the same instance). */
  pairing?: PairingManager;
  /** Graded caller records for /record and /leaderboard. Absent or null: those commands say records are off. */
  recordProvider?: ChatRecordProvider | null;
  /** Chats followed from boot, e.g. parsed from TELEGRAM_DEFAULT_CHAT_ID. */
  initialFollowedChatIds?: Iterable<string>;
  /** Only emit messages from followed chats. Default true. */
  requireFollow?: boolean;
  /**
   * Telegram user ids allowed to get a pairing code with /pair (GLINT_TELEGRAM_OWNER_IDS).
   * undefined = anyone (library default); [] = nobody, and /pair answers with the caller's id so
   * the operator can add it. TelegramBot.fromEnv always sets it from the environment.
   */
  pairingAllowedUserIds?: readonly number[];
  /** When a session is active, only the paired Telegram user may /follow or /unfollow. Default true. */
  restrictFollowToPairedUser?: boolean;
  /** getUpdates long-poll timeout in seconds. Default 25. */
  pollTimeoutSec?: number;
  /** Backoff after the first error. Default 1000 ms, doubling up to maxBackoffMs. */
  baseBackoffMs?: number;
  /** Backoff cap. Default 30_000 ms. */
  maxBackoffMs?: number;
  /** Skip updates queued before start() (avoids replaying stale chatter). Default false. */
  skipBacklog?: boolean;
  /** Override for tests / local Bot API server. Default https://api.telegram.org */
  apiBase?: string;
  fetchImpl?: FetchLike;
  /** Injectable abortable sleep for tests. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  now?: () => number;
}

export class TelegramApiError extends Error {
  constructor(
    readonly method: string,
    message: string,
    /** Telegram error_code (HTTP-like) or null for network/parse failures. */
    readonly errorCode: number | null,
    readonly retryAfterSec: number | null = null,
  ) {
    super(`Telegram ${method} failed${errorCode ? ` (${errorCode})` : ''}: ${message}`);
    this.name = 'TelegramApiError';
  }
}

/* ------------------------------------------------------------------------ */
/* Pure helpers                                                             */
/* ------------------------------------------------------------------------ */

export interface ParsedCommand {
  /** Lower-case command without "/" or "@bot" suffix, e.g. "pair". */
  name: string;
  /** "@BotName" target if present, without "@". */
  target: string | null;
  args: string;
}

/** Parses "/pair@GlintBot extra" -> { name: "pair", target: "GlintBot", args: "extra" }. */
export function parseCommand(text: string): ParsedCommand | null {
  const m = text.trim().match(/^\/([A-Za-z0-9_]{1,32})(?:@([A-Za-z0-9_]{3,64}))?(?:\s+([\s\S]*))?$/);
  if (!m) return null;
  return { name: m[1].toLowerCase(), target: m[2] ?? null, args: (m[3] ?? '').trim() };
}

/** Exponential backoff: base * 2^(n-1), capped. n = consecutive error count (>= 1). */
export function backoffDelayMs(consecutiveErrors: number, baseMs: number, maxMs: number): number {
  const n = Math.max(1, consecutiveErrors);
  return Math.min(maxMs, baseMs * 2 ** Math.min(n - 1, 30));
}

function chatTitleOf(chat: TgChat): string {
  if (chat.title) return chat.title;
  const name = [chat.first_name, chat.last_name].filter(Boolean).join(' ');
  return name || (chat.username ? `@${chat.username}` : String(chat.id));
}

function displayNameOf(user: TgUser): string {
  return [user.first_name, user.last_name].filter(Boolean).join(' ') || user.username || String(user.id);
}

/**
 * Who posted a message. `senderId` is the identity calls are recorded under: the Telegram user id
 * ("id:42"), or the sending chat's id for a channel post. `senderHandle` is only the label:
 * "@username" when there is one, else the display name, which never starts with "@" so a name
 * cannot pass for someone's handle.
 */
function senderOf(msg: TgMessage): { fromUsername: string | null; fromDisplayName: string; senderHandle: string; senderId: string } {
  const user = msg.from;
  const senderChat = msg.sender_chat;
  const fromUsername = user?.username ?? senderChat?.username ?? null;
  const fromDisplayName = user ? displayNameOf(user) : senderChat ? chatTitleOf(senderChat) : 'unknown';
  // An anonymous group admin posts with `from` = GroupAnonymousBot and `sender_chat` = the group.
  const idSource = senderChat?.id ?? user?.id ?? msg.chat.id;
  const plainName = fromDisplayName.replace(/^[@\s]+/, '') || 'unknown';
  return { fromUsername, fromDisplayName, senderHandle: fromUsername ? `@${fromUsername}` : plainName, senderId: `id:${idSource}` };
}

/**
 * The message a command replies to, or null. Inside a forum topic every message "replies" to the
 * service message that opened the topic; that is not a reply to a person.
 */
function repliedMessage(msg: TgMessage): TgMessage | null {
  const r = msg.reply_to_message;
  if (!r) return null;
  if (r.forum_topic_created !== undefined) return null;
  if (msg.is_topic_message && msg.message_thread_id !== undefined && r.message_id === msg.message_thread_id) return null;
  return r;
}

/** Converts a Telegram message to Glint's normalized shape (null if it has no text). */
export function normalizeMessage(msg: TgMessage): IncomingTelegramMessage | null {
  const text = (msg.text ?? msg.caption ?? '').trim();
  if (!text) return null;
  const user = msg.from;
  const senderChat = msg.sender_chat;
  const { fromUsername, fromDisplayName, senderHandle, senderId } = senderOf(msg);
  return {
    chatId: String(msg.chat.id),
    chatTitle: chatTitleOf(msg.chat),
    chatType: msg.chat.type,
    messageId: msg.message_id,
    fromUsername,
    fromUserId: user?.id ?? null,
    fromDisplayName,
    senderHandle,
    senderId,
    fromIsBot: user?.is_bot ?? false,
    text,
    date: msg.date,
  };
}

/**
 * Sends one Bot API request on a fresh TLS connection (no keep-alive reuse).
 *
 * Why: the long poll keeps its own connection busy, so connections used for occasional sends sit
 * idle for minutes. Some home routers and NATs drop idle TCP connections without telling either
 * side; when fetch later reuses such a socket the request hangs until our timeout and the message
 * is never sent (seen live: "sendMessage failed: timeout" after a few idle minutes, then success on
 * the next try). A fresh connection per send costs one TLS handshake (about 100 ms) and cannot be
 * stale. The long poll still uses the global fetch.
 */
export const freshConnectionFetch: FetchLike = (input, init) =>
  new Promise<Response>((resolve, reject) => {
    const url = new URL(String(input));
    const signal = init?.signal ?? undefined;
    if (signal?.aborted) {
      reject(new DOMException('aborted', 'AbortError'));
      return;
    }
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => {
      headers[k] = v;
    });
    const body = typeof init?.body === 'string' ? init.body : '';
    headers['content-length'] = String(Buffer.byteLength(body));
    const req = https.request(
      { protocol: url.protocol, hostname: url.hostname, port: url.port || 443, path: url.pathname + url.search, method: init?.method ?? 'GET', headers, agent: false },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve(new Response(Buffer.concat(chunks), { status: res.statusCode ?? 0 })));
        res.on('error', reject);
      },
    );
    const onAbort = () => req.destroy(new DOMException('aborted', 'AbortError'));
    signal?.addEventListener('abort', onAbort, { once: true });
    req.on('error', (err) => {
      signal?.removeEventListener('abort', onAbort);
      reject(err);
    });
    req.on('close', () => signal?.removeEventListener('abort', onAbort));
    req.end(body);
  });

const defaultSleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });

const HELP_TEXT = [
  'Glint turns this chat into a heads-up display on Even Realities G2 glasses.',
  '',
  '/pair - get a 6-digit code to link your Glint glasses (valid 2 min, single use)',
  '/follow - (in a group) show this group\'s trade signals on the glasses',
  '/unfollow - stop following this group',
  '/status - show pairing and follow status',
  '',
  'For everyone in a followed group:',
  '/record - your own graded calls in this group over the last 30 days',
  '/record @name - the same for someone else (or reply to their message with /record)',
  '/leaderboard - who in this group has the best record',
  '',
  'A call is a message with a coin and a clear long or short. Glint grades it 4 hours later against Hyperliquid prices.',
  'Trades are Hyperliquid TESTNET only. Records count past calls: they do not predict and are not financial advice.',
].join('\n');

/* ------------------------------------------------------------------------ */
/* Bot                                                                      */
/* ------------------------------------------------------------------------ */

export class TelegramBot {
  readonly pairing: PairingManager;

  private readonly token: string;
  private readonly apiBase: string;
  private readonly fetchImpl: FetchLike;
  /** Used for every method except getUpdates (see freshConnectionFetch). */
  private readonly sendFetchImpl: FetchLike;
  private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  private readonly now: () => number;
  private readonly opts: TelegramBotOptions;
  private readonly followed: Set<string>;
  /** chat id -> when the bot last answered /record or /leaderboard there. */
  private readonly recordReplyAt = new Map<string, number>();

  private abort: AbortController | null = null;
  private loop: Promise<void> | null = null;
  private status: BotStatus;

  constructor(opts: TelegramBotOptions) {
    if (!opts.token || !/^\d+:[A-Za-z0-9_-]{20,}$/.test(opts.token.trim())) {
      throw new Error('TelegramBot: a valid bot token ("<id>:<secret>") is required');
    }
    this.opts = opts;
    this.token = opts.token.trim();
    this.apiBase = (opts.apiBase ?? 'https://api.telegram.org').replace(/\/+$/, '');
    this.fetchImpl = opts.fetchImpl ?? ((input, init) => fetch(input, init));
    this.sendFetchImpl = opts.fetchImpl ?? freshConnectionFetch;
    this.sleep = opts.sleep ?? defaultSleep;
    this.now = opts.now ?? Date.now;
    this.pairing = opts.pairing ?? new PairingManager();
    this.followed = new Set([...(opts.initialFollowedChatIds ?? [])].map(String).filter(Boolean));
    this.status = {
      state: 'idle',
      running: false,
      bot: null,
      offset: 0,
      lastPollOkAt: null,
      lastError: null,
      consecutiveErrors: 0,
      updatesProcessed: 0,
      messagesEmitted: 0,
      followedChatIds: [...this.followed],
    };
  }

  /**
   * Creates a bot from TELEGRAM_BOT_TOKEN (+ optional TELEGRAM_DEFAULT_CHAT_ID /
   * TELEGRAM_FOLLOW_CHAT_IDS, comma-separated, as initially followed chats).
   * Returns an explicit error instead of throwing when the token is missing.
   */
  static fromEnv(
    opts: Omit<TelegramBotOptions, 'token'> = {},
    env: Record<string, string | undefined> = process.env,
  ): { ok: true; bot: TelegramBot } | { ok: false; error: string } {
    const token = env.TELEGRAM_BOT_TOKEN?.trim();
    if (!token) return { ok: false, error: 'TELEGRAM_BOT_TOKEN is not set; Telegram listener disabled' };
    const fromEnvChats = [env.TELEGRAM_DEFAULT_CHAT_ID, ...(env.TELEGRAM_FOLLOW_CHAT_IDS ?? '').split(',')]
      .map((s) => s?.trim())
      .filter((s): s is string => Boolean(s));
    try {
      const bot = new TelegramBot({
        ...opts,
        token,
        initialFollowedChatIds: [...fromEnvChats, ...(opts.initialFollowedChatIds ?? [])],
        pairingAllowedUserIds: opts.pairingAllowedUserIds ?? parseAllowedUserIds(env.GLINT_TELEGRAM_OWNER_IDS),
      });
      return { ok: true, bot };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }

  /* ---------------------------- HTTP layer ---------------------------- */

  private redact(text: string): string {
    return text.split(this.token).join('<token>');
  }

  /**
   * Calls a Bot API method. Throws TelegramApiError on transport errors,
   * non-JSON bodies or `ok: false` responses.
   */
  async call<T>(
    method: string,
    params: Record<string, unknown> = {},
    opts: { signal?: AbortSignal; timeoutMs?: number } = {},
  ): Promise<T> {
    const controller = new AbortController();
    const onOuterAbort = () => controller.abort();
    opts.signal?.addEventListener('abort', onOuterAbort, { once: true });
    if (opts.signal?.aborted) controller.abort();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 15_000);
    try {
      let res: Response;
      try {
        const doFetch = method === 'getUpdates' ? this.fetchImpl : this.sendFetchImpl;
        res = await doFetch(`${this.apiBase}/bot${this.token}/${method}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(params),
          signal: controller.signal,
        });
      } catch (err) {
        const reason = opts.signal?.aborted ? 'aborted' : controller.signal.aborted ? 'timeout' : (err as Error).message;
        throw new TelegramApiError(method, this.redact(reason), null);
      }
      let body: TgResponse<T>;
      try {
        body = (await res.json()) as TgResponse<T>;
      } catch {
        throw new TelegramApiError(method, `non-JSON response (HTTP ${res.status})`, res.status || null);
      }
      if (!body.ok || body.result === undefined) {
        throw new TelegramApiError(
          method,
          this.redact(body.description ?? `HTTP ${res.status}`),
          body.error_code ?? res.status ?? null,
          body.parameters?.retry_after ?? null,
        );
      }
      return body.result;
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onOuterAbort);
    }
  }

  /** Health check: confirms the token and reports whether privacy mode is off. */
  async getMe(opts: { signal?: AbortSignal } = {}): Promise<BotIdentity> {
    const me = await this.call<TgUser>('getMe', {}, opts);
    const identity: BotIdentity = {
      id: me.id,
      username: me.username ?? '',
      firstName: me.first_name,
      canReadAllGroupMessages: me.can_read_all_group_messages ?? false,
    };
    this.status.bot = identity;
    return identity;
  }

  /** Removes a webhook so getUpdates works (Telegram returns 409 otherwise). Keeps pending updates. */
  async deleteWebhook(): Promise<boolean> {
    return this.call<boolean>('deleteWebhook', { drop_pending_updates: false });
  }

  /**
   * Sends `text` to `chatId`, threaded under `replyToMessageId` when given
   * (reply_parameters; falls back to a plain message if the original was deleted).
   */
  async sendReply(chatId: string | number, text: string, replyToMessageId?: number): Promise<SendResult> {
    const body = typeof text === 'string' ? text.trim() : '';
    if (!body) return { ok: false, error: 'reply text is empty', errorCode: null };
    if (body.length > 4096) return { ok: false, error: 'reply text exceeds 4096 characters', errorCode: null };
    if (replyToMessageId !== undefined && !(Number.isInteger(replyToMessageId) && replyToMessageId > 0)) {
      return { ok: false, error: `invalid replyToMessageId ${replyToMessageId}`, errorCode: null };
    }
    const params: Record<string, unknown> = {
      chat_id: chatId,
      text: body,
      link_preview_options: { is_disabled: true },
    };
    if (replyToMessageId !== undefined) {
      params.reply_parameters = { message_id: replyToMessageId, allow_sending_without_reply: true };
    }
    try {
      const sent = await this.call<TgMessage>('sendMessage', params);
      return { ok: true, messageId: sent.message_id, chatId: String(sent.chat.id), date: sent.date };
    } catch (err) {
      const e = err as TelegramApiError;
      return { ok: false, error: e.message, errorCode: e.errorCode ?? null };
    }
  }

  /* ---------------------------- Follow list ---------------------------- */

  isFollowing(chatId: string | number): boolean {
    return this.followed.has(String(chatId));
  }

  getFollowedChatIds(): string[] {
    return [...this.followed];
  }

  follow(chatId: string | number): void {
    this.followed.add(String(chatId));
    this.syncFollowStatus();
  }

  unfollow(chatId: string | number): void {
    this.followed.delete(String(chatId));
    this.syncFollowStatus();
  }

  private syncFollowStatus(): void {
    this.status.followedChatIds = [...this.followed];
    try {
      this.opts.onFollowChange?.(this.getFollowedChatIds());
    } catch (err) {
      this.reportError(err);
    }
  }

  /* ---------------------------- Polling ---------------------------- */

  getStatus(): BotStatus {
    return { ...this.status, followedChatIds: [...this.followed], bot: this.status.bot && { ...this.status.bot } };
  }

  /** Starts the long-polling loop in the background. Idempotent. */
  start(): void {
    if (this.loop) return;
    this.abort = new AbortController();
    this.status.running = true;
    this.status.state = 'polling';
    const signal = this.abort.signal;
    this.loop = this.runLoop(signal).finally(() => {
      this.status.running = false;
      if (this.status.state !== 'unauthorized') this.status.state = 'stopped';
      this.loop = null;
      this.abort = null;
    });
  }

  /** Aborts the in-flight getUpdates call and resolves once the loop has exited. */
  async stop(): Promise<void> {
    this.abort?.abort();
    await this.loop;
  }

  /** Resolves when the polling loop exits (for tests / graceful shutdown). */
  whenStopped(): Promise<void> {
    return this.loop ?? Promise.resolve();
  }

  private reportError(err: unknown): void {
    const e = err instanceof Error ? err : new Error(String(err));
    this.status.lastError = this.redact(e.message);
    try {
      this.opts.onError?.(e);
    } catch {
      /* never let a logging callback kill the loop */
    }
  }

  private async runLoop(signal: AbortSignal): Promise<void> {
    const pollTimeoutSec = this.opts.pollTimeoutSec ?? 25;
    const baseBackoff = this.opts.baseBackoffMs ?? 1_000;
    const maxBackoff = this.opts.maxBackoffMs ?? 30_000;
    let needsBacklogSkip = this.opts.skipBacklog ?? false;

    while (!signal.aborted) {
      try {
        if (!this.status.bot) await this.getMe({ signal });
        if (needsBacklogSkip) {
          await this.skipPendingUpdates(signal);
          needsBacklogSkip = false;
        }
        this.status.state = 'polling';
        const updates = await this.call<TgUpdate[]>(
          'getUpdates',
          { offset: this.status.offset, timeout: pollTimeoutSec, allowed_updates: ['message', 'channel_post'] },
          { signal, timeoutMs: (pollTimeoutSec + 10) * 1_000 },
        );
        this.status.consecutiveErrors = 0;
        this.status.lastPollOkAt = this.now();
        for (const update of updates) {
          if (signal.aborted) break;
          // Advance first: a handler failure must not make us re-fetch the same update forever.
          this.status.offset = Math.max(this.status.offset, update.update_id + 1);
          this.status.updatesProcessed += 1;
          try {
            await this.handleUpdate(update);
          } catch (err) {
            this.reportError(err);
          }
        }
      } catch (err) {
        if (signal.aborted) break;
        this.status.consecutiveErrors += 1;
        const apiErr = err instanceof TelegramApiError ? err : null;
        if (apiErr?.errorCode === 401 || apiErr?.errorCode === 404) {
          this.reportError(new Error(`${apiErr.message} - check TELEGRAM_BOT_TOKEN; polling stopped`));
          this.status.state = 'unauthorized';
          return;
        }
        if (apiErr?.errorCode === 409) {
          this.reportError(
            new Error(`${apiErr.message} - another getUpdates consumer or a webhook is active (call deleteWebhook)`),
          );
        } else {
          this.reportError(err);
        }
        this.status.state = 'backoff';
        const delay = apiErr?.retryAfterSec
          ? apiErr.retryAfterSec * 1_000
          : backoffDelayMs(this.status.consecutiveErrors, baseBackoff, maxBackoff);
        await this.sleep(delay, signal);
      }
    }
  }

  /** Telegram: offset=-1 returns only the newest update; confirming past it drops the backlog. */
  private async skipPendingUpdates(signal: AbortSignal): Promise<void> {
    const last = await this.call<TgUpdate[]>('getUpdates', { offset: -1, timeout: 0 }, { signal });
    if (last.length) this.status.offset = last[last.length - 1].update_id + 1;
  }

  /* ---------------------------- Update handling ---------------------------- */

  /** Processes one update: commands are answered, other text is emitted. Exposed for tests. */
  async handleUpdate(update: TgUpdate): Promise<void> {
    const msg = update.message ?? update.channel_post;
    if (!msg) return;
    const normalized = normalizeMessage(msg);
    if (!normalized) return;

    const cmd = parseCommand(normalized.text);
    if (cmd) {
      const myName = this.status.bot?.username;
      // "/pair@OtherBot" is for another bot in the group.
      if (cmd.target && myName && cmd.target.toLowerCase() !== myName.toLowerCase()) return;
      await this.handleCommand(cmd, msg, normalized);
      return;
    }

    if ((this.opts.requireFollow ?? true) && !this.isFollowing(normalized.chatId)) return;
    this.status.messagesEmitted += 1;
    try {
      await this.opts.onMessage?.(normalized);
    } catch (err) {
      this.reportError(err);
    }
  }

  private async handleCommand(cmd: ParsedCommand, msg: TgMessage, n: IncomingTelegramMessage): Promise<void> {
    const reply = (text: string) => this.sendReply(n.chatId, text, n.messageId);
    const isGroup = n.chatType === 'group' || n.chatType === 'supergroup';

    switch (cmd.name) {
      case 'start':
      case 'help':
        await reply(HELP_TEXT);
        return;

      case 'pair':
        await this.handlePair(msg, n, isGroup);
        return;

      case 'follow':
      case 'unfollow': {
        if (!isGroup && n.chatType !== 'channel') {
          await reply(`Send /${cmd.name} inside the group you want Glint to ${cmd.name === 'follow' ? 'watch' : 'stop watching'}.`);
          return;
        }
        if (!this.mayChangeFollows(msg.from)) {
          await reply('Only the Glint owner can change what Glint follows.');
          return;
        }
        if (cmd.name === 'follow') {
          this.follow(n.chatId);
          const privacyNote =
            this.status.bot && !this.status.bot.canReadAllGroupMessages
              ? '\n\nNote: my privacy mode is ON, so I only see commands. Disable it in @BotFather (/setprivacy) or make me an admin.'
              : '';
          await reply(`Glint is now following "${n.chatTitle}". Messages with a ticker and a clear direction will reach the glasses.${privacyNote}`);
        } else {
          this.unfollow(n.chatId);
          await reply(`Glint stopped following "${n.chatTitle}".`);
        }
        return;
      }

      case 'status': {
        const session = this.pairing.getActiveSession();
        const lines = [
          session ? `Paired: ${session.telegramHandle}` : 'Paired: no (send /pair)',
          `Following this chat: ${this.isFollowing(n.chatId) ? 'yes' : 'no'}`,
          `Followed chats: ${this.followed.size}`,
        ];
        await reply(lines.join('\n'));
        return;
      }

      case 'record':
      case 'leaderboard':
        await this.handleRecordCommand(cmd, msg, n);
        return;

      default:
        return; // unknown commands are ignored, not emitted
    }
  }

  /**
   * /follow and /unfollow need a real user: an owner id (GLINT_TELEGRAM_OWNER_IDS) or the paired
   * user. A channel post has no `from` and is refused. An empty owner list means nobody; with no
   * owner list at all (library default) any user may, unless someone else is paired.
   */
  private mayChangeFollows(from: TgUser | undefined): boolean {
    if (!from || from.is_bot) return false;
    const owners = this.opts.pairingAllowedUserIds;
    const session = this.pairing.getActiveSession();
    const isPaired = session?.identity.userId === from.id;
    if (owners) return owners.includes(from.id) || isPaired;
    if ((this.opts.restrictFollowToPairedUser ?? true) && session) return isPaired;
    return true;
  }

  /**
   * /record and /leaderboard: read-only, open to everyone in the chat. They only ever read the
   * records of the chat the command was sent in (`n.chatId` comes from Telegram, never from the
   * command text), and answer at most once per chat per RECORD_REPLY_COOLDOWN_MS; a command inside
   * the cooldown is dropped silently so the bot cannot be used to flood the group.
   */
  private async handleRecordCommand(cmd: ParsedCommand, msg: TgMessage, n: IncomingTelegramMessage): Promise<void> {
    const at = this.now();
    const last = this.recordReplyAt.get(n.chatId);
    if (last !== undefined && at - last < RECORD_REPLY_COOLDOWN_MS) return;
    this.recordReplyAt.set(n.chatId, at);
    if (this.recordReplyAt.size > 500) {
      for (const [id, t] of this.recordReplyAt) if (at - t >= RECORD_REPLY_COOLDOWN_MS) this.recordReplyAt.delete(id);
    }
    const reply = (text: string) => this.sendReply(n.chatId, text, n.messageId);

    if (!this.isFollowing(n.chatId)) {
      const isGroup = n.chatType === 'group' || n.chatType === 'supergroup' || n.chatType === 'channel';
      await reply(
        isGroup
          ? 'Glint is not following this chat, so it has no caller records here. The paired Glint user can send /follow in this chat; calls posted after that are graded.'
          : 'Caller records are kept per group. Send /record or /leaderboard inside a group that Glint follows.',
      );
      return;
    }
    const provider = this.opts.recordProvider;
    if (!provider) {
      await reply('Caller records are turned off on this Glint server.');
      return;
    }

    let records: ChatRecords;
    try {
      records = await provider.getChatRecords(n.chatId);
    } catch (err) {
      this.reportError(err);
      await reply('Could not read the caller records right now. Try again in a minute.');
      return;
    }
    const textOpts = { horizonHours: records.horizonHours, windowDays: records.windowDays };

    if (cmd.name === 'leaderboard') {
      await reply(formatLeaderboard(records.senders, textOpts));
      return;
    }

    // /record @handle > /record as a reply > the sender's own record.
    // A typed name resolves by the label each sender has now (current @username); a reply or the
    // sender's own record resolves by Telegram id, falling back to the label.
    const replied = repliedMessage(msg);
    const who = cmd.args ? null : replied ? senderOf(replied) : { senderHandle: n.senderHandle, senderId: n.senderId };
    const wanted = cmd.args ? cmd.args.slice(0, 80) : who!.senderHandle;
    const key = lookupSenderKey(wanted);
    const found =
      (who ? records.senders.find((s) => s.senderId !== undefined && s.senderId === who.senderId) : undefined) ??
      records.senders.find((s) => senderKey(s.sender) === key);
    const summary: SenderSummary = found ?? {
      // No call from this sender in this chat: an empty record, never a made-up one.
      sender: key.startsWith('@') ? normalizeSenderHandle(wanted) : senderLabel(wanted),
      green: 0,
      red: 0,
      total: 0,
      pending: 0,
      winRatePct: null,
      avgMovePct: null,
      windowDays: records.windowDays,
      hudLabel: formatTrackRecordLabel(wanted, 0, 0, records.windowDays),
    };
    await reply(formatCallerRecord(summary, textOpts));
  }

  private async handlePair(msg: TgMessage, n: IncomingTelegramMessage, isGroup: boolean): Promise<void> {
    if (!msg.from || msg.from.is_bot) {
      await this.sendReply(n.chatId, 'Pairing needs a real Telegram user account.', n.messageId);
      return;
    }
    const owners = this.opts.pairingAllowedUserIds;
    if (owners && !owners.includes(msg.from.id)) {
      await this.sendReply(
        n.chatId,
        owners.length === 0
          ? `This Glint server has no owner yet. Your Telegram user id is ${msg.from.id}. If this is your server, set GLINT_TELEGRAM_OWNER_IDS=${msg.from.id} in its .env, restart it and send /pair again.`
          : 'This Glint server only pairs with its owner.',
        n.messageId,
      );
      return;
    }
    const identity: TelegramIdentity = {
      userId: msg.from.id,
      username: msg.from.username ?? null,
      displayName: displayNameOf(msg.from),
      chatId: n.chatId,
      chatTitle: n.chatTitle,
      chatType: n.chatType,
    };
    const issued = this.pairing.issueCode(identity);
    if (!issued.ok) {
      await this.sendReply(
        n.chatId,
        `Please wait ${Math.ceil(issued.retryAfterMs / 1000)} s before requesting another code.`,
        n.messageId,
      );
      return;
    }
    const ttlSec = Math.round((issued.issued.expiresAt - issued.issued.issuedAt) / 1000);
    const codeText = [
      `Your Glint pairing code: ${issued.issued.code}`,
      '',
      `Enter it in the Glint app on your glasses within ${ttlSec} seconds. It works once.`,
      `Linked to ${telegramHandleOf(identity)} in "${n.chatTitle}".`,
    ].join('\n');

    if (isGroup) {
      // Prefer a DM so the code is not visible to the whole group.
      const dm = await this.sendReply(msg.from.id, codeText);
      if (dm.ok) {
        await this.sendReply(n.chatId, 'Sent you a pairing code by direct message.', n.messageId);
        return;
      }
      // 403 = the user never opened a DM with the bot. The code is never posted in a group.
      await this.sendReply(n.chatId, 'Open a direct chat with me and send /pair there.', n.messageId);
      return;
    }
    await this.sendReply(n.chatId, codeText, n.messageId);
  }
}
