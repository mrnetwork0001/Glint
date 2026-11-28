/**
 * Live Telegram cards and the chat history for summaries, kept across restarts
 * (data/signals.json by default, GLINT_SIGNALS_PATH to override).
 *
 * Only what is needed to hydrate a card again is stored: the raw TelegramSignal and its hydrate
 * meta (source, noise score, payment request). Market data (marks, funding, odds, positions) is
 * never stored: it is fetched fresh when the server hydrates the cards on start. Demo and manual
 * cards are not stored.
 *
 * Same tolerant JSON style as settings_store.ts: everything is re-validated on load, a broken or
 * missing file means an empty store and a warning, never a crash, and writes go to a temp file
 * that is renamed over the old one.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { AssistantChatMessage } from './assistant/ports.ts';
import type { TelegramSignal } from '../src/types/glint.ts';

export const DEFAULT_SIGNALS_PATH = path.resolve(process.cwd(), 'data', 'signals.json');
/** Cards kept on disk (the same cap as the in-memory store). */
export const MAX_STORED_SIGNALS = 60;
/** Messages kept per chat (the same cap as the in-memory chat history). */
export const MAX_STORED_CHAT_MESSAGES = 40;
const MAX_STORED_CHATS = 50;

/** What hydrate() needs besides the signal. `invoice` is the payment request, as JSON. */
export interface StoredSignalMeta {
  source: 'LIVE_TELEGRAM';
  noise: { score: number; reasons: string[] } | null;
  invoice: unknown;
}

export interface StoredSignal {
  signal: TelegramSignal;
  meta: StoredSignalMeta;
}

interface SignalsFile {
  version: 1;
  /** Newest first. */
  signals: StoredSignal[];
  chatHistory: Record<string, AssistantChatMessage[]>;
}

export interface SignalStore {
  readonly filePath: string;
  /** Stored cards, newest first (copies). */
  signals(): StoredSignal[];
  /** Stored chat history per chat id, oldest message first (copies). */
  chatHistory(): Record<string, AssistantChatMessage[]>;
  /** Replace what is stored (written about a second later; `flush` writes at once). */
  save(signals: readonly StoredSignal[], chatHistory: ReadonlyMap<string, readonly AssistantChatMessage[]>): void;
  /** Write a pending save now (on shutdown). */
  flush(): void;
}

export interface SignalStoreOptions {
  filePath?: string;
  /** Disable disk reads and writes (tests). */
  persist?: boolean;
}

const COINS = new Set(['ETH', 'SOL', 'BTC', 'TON']);
const DIRECTIONS = new Set(['LONG', 'SHORT', 'NEUTRAL']);
const str = (v: unknown, max = 4096): string | null => (typeof v === 'string' && v.length <= max ? v : null);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Validate one stored card; null = not usable. */
export function toStoredSignal(raw: unknown): StoredSignal | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as { signal?: Record<string, unknown>; meta?: Record<string, unknown> };
  const s = r.signal;
  if (!s || typeof s !== 'object') return null;
  const chatId = str(s.chatId, 64);
  const chatTitle = str(s.chatTitle, 256);
  const senderHandle = str(s.senderHandle, 256);
  const rawText = str(s.rawText);
  const distilledText = str(s.distilledText, 512);
  const polymarketQuery = str(s.polymarketQuery, 256);
  if (!chatId || chatTitle === null || !senderHandle || rawText === null || distilledText === null || polymarketQuery === null) return null;
  if (!Number.isInteger(s.messageId) || !finite(s.timestamp)) return null;
  if (!COINS.has(String(s.detectedTicker)) || !DIRECTIONS.has(String(s.detectedDirection))) return null;
  const senderId = typeof s.senderId === 'string' && /^id:-?\d+$/.test(s.senderId) ? s.senderId : undefined;
  const signal: TelegramSignal = {
    messageId: s.messageId as number,
    chatId,
    chatTitle,
    senderHandle,
    ...(senderId ? { senderId } : {}),
    rawText,
    distilledText,
    timestamp: s.timestamp,
    detectedTicker: s.detectedTicker as TelegramSignal['detectedTicker'],
    detectedDirection: s.detectedDirection as TelegramSignal['detectedDirection'],
    polymarketQuery,
  };
  const m = r.meta ?? {};
  const noiseRaw = m.noise as { score?: unknown; reasons?: unknown } | null | undefined;
  const noise =
    noiseRaw && finite(noiseRaw.score) && Array.isArray(noiseRaw.reasons)
      ? { score: noiseRaw.score, reasons: noiseRaw.reasons.filter((x): x is string => typeof x === 'string').slice(0, 20) }
      : null;
  const invoice = m.invoice && typeof m.invoice === 'object' ? m.invoice : null;
  return { signal, meta: { source: 'LIVE_TELEGRAM', noise, invoice } };
}

function toChatMessage(raw: unknown): AssistantChatMessage | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const sender = str(r.sender, 256);
  const text = str(r.text);
  if (sender === null || text === null || !finite(r.at)) return null;
  return { sender, text, at: r.at };
}

export function createSignalStore(opts: SignalStoreOptions = {}): SignalStore {
  const filePath = opts.filePath ?? DEFAULT_SIGNALS_PATH;
  const persist = opts.persist ?? true;
  let state: SignalsFile = { version: 1, signals: [], chatHistory: {} };

  if (persist && fs.existsSync(filePath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<SignalsFile>;
      const signals = (Array.isArray(raw.signals) ? raw.signals : [])
        .map(toStoredSignal)
        .filter((s): s is StoredSignal => s !== null)
        .slice(0, MAX_STORED_SIGNALS);
      const chatHistory: Record<string, AssistantChatMessage[]> = {};
      if (raw.chatHistory && typeof raw.chatHistory === 'object') {
        for (const [chatId, list] of Object.entries(raw.chatHistory).slice(0, MAX_STORED_CHATS)) {
          if (!Array.isArray(list)) continue;
          const msgs = list.map(toChatMessage).filter((x): x is AssistantChatMessage => x !== null).slice(-MAX_STORED_CHAT_MESSAGES);
          if (msgs.length) chatHistory[chatId] = msgs;
        }
      }
      state = { version: 1, signals, chatHistory };
    } catch (err) {
      console.warn(`[signals] could not read ${filePath}: ${(err as Error).message}; starting empty`);
    }
  }

  let writeTimer: ReturnType<typeof setTimeout> | null = null;
  function write(): void {
    if (!persist) return;
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const tmp = `${filePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
      fs.renameSync(tmp, filePath);
    } catch (err) {
      console.warn(`[signals] could not write ${filePath}: ${(err as Error).message}`);
    }
  }

  return {
    filePath,
    signals: () => state.signals.map((s) => ({ signal: { ...s.signal }, meta: { ...s.meta } })),
    chatHistory: () => Object.fromEntries(Object.entries(state.chatHistory).map(([k, v]) => [k, v.map((m) => ({ ...m }))])),
    save(signals, chatHistory) {
      const history: Record<string, AssistantChatMessage[]> = {};
      for (const [chatId, list] of [...chatHistory].slice(-MAX_STORED_CHATS)) {
        if (list.length) history[chatId] = list.slice(-MAX_STORED_CHAT_MESSAGES).map((m) => ({ ...m }));
      }
      state = { version: 1, signals: signals.slice(0, MAX_STORED_SIGNALS).map((s) => ({ signal: { ...s.signal }, meta: { ...s.meta } })), chatHistory: history };
      if (!persist || writeTimer) return;
      writeTimer = setTimeout(() => {
        writeTimer = null;
        write();
      }, 1_000);
      writeTimer.unref?.();
    },
    flush() {
      if (writeTimer) {
        clearTimeout(writeTimer);
        writeTimer = null;
        write();
      }
    },
  };
}
