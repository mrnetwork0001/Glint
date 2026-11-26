/**
 * Persisted server-side user settings (data/settings.json by default).
 *
 * Holds the Mini App settings (risk limits, guardian, noise filter, sizing by record, alert
 * messages), the
 * order-protection defaults (auto TP/SL percentages), followed chats and chats the bot has seen.
 * Everything is re-validated on load and on save; risk limits can only be tighter than the hard
 * ceilings. A file written before a setting existed still loads: the missing field takes its
 * default (clampMiniAppSettings), e.g. `sizing.byRecord` -> true,
 * `alerts.telegramDm` -> true.
 */
import fs from 'node:fs';
import path from 'node:path';
import { clampMiniAppSettings, DEFAULT_MINIAPP_SETTINGS } from '../src/miniapp/settings.ts';
import type { ChatKind, MiniAppSettings, RiskCeilings } from '../src/miniapp/api_types.ts';

export interface OrderProtectionSettings {
  /** Take-profit distance from mark, % of price. */
  takeProfitPct: number;
  /** Stop-loss distance from mark, % of price. Always on (> 0). */
  stopLossPct: number;
}

export const ORDER_PROTECTION_BOUNDS = Object.freeze({
  takeProfitPct: { min: 0.5, max: 50 },
  stopLossPct: { min: 0.2, max: 20 },
});

export const DEFAULT_ORDER_PROTECTION: Readonly<OrderProtectionSettings> = Object.freeze({
  takeProfitPct: 3,
  stopLossPct: 1.5,
});

export interface KnownChat {
  chatId: string;
  title: string;
  type: ChatKind;
  lastMessageAt: number | null;
}

export interface PersistedState {
  version: 1;
  settings: MiniAppSettings;
  orderProtection: OrderProtectionSettings;
  followedChatIds: string[];
  knownChats: KnownChat[];
}

export const DEFAULT_SETTINGS_PATH = path.resolve(process.cwd(), 'data', 'settings.json');

function clampPct(raw: unknown, fallback: number, min: number, max: number, adjusted: string[], p: string): number {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() ? Number(raw) : NaN;
  if (!Number.isFinite(n)) {
    if (raw !== undefined) adjusted.push(p);
    return fallback;
  }
  const v = Math.round(Math.min(max, Math.max(min, n)) * 100) / 100;
  if (v !== n) adjusted.push(p);
  return v;
}

export function clampOrderProtection(
  input: unknown,
  base: OrderProtectionSettings = DEFAULT_ORDER_PROTECTION,
): { orderProtection: OrderProtectionSettings; adjusted: string[] } {
  const adjusted: string[] = [];
  const r = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  const b = ORDER_PROTECTION_BOUNDS;
  return {
    orderProtection: {
      takeProfitPct: clampPct(r.takeProfitPct, base.takeProfitPct, b.takeProfitPct.min, b.takeProfitPct.max, adjusted, 'orderProtection.takeProfitPct'),
      stopLossPct: clampPct(r.stopLossPct, base.stopLossPct, b.stopLossPct.min, b.stopLossPct.max, adjusted, 'orderProtection.stopLossPct'),
    },
    adjusted,
  };
}

export interface SettingsStore {
  readonly filePath: string;
  get(): PersistedState;
  /** Clamp + persist Mini App settings. */
  saveSettings(input: unknown, ceilings: RiskCeilings): { settings: MiniAppSettings; adjusted: string[] };
  saveOrderProtection(input: unknown): { orderProtection: OrderProtectionSettings; adjusted: string[] };
  setFollowed(chatIds: string[]): void;
  touchChat(chat: KnownChat): void;
}

export interface SettingsStoreOptions {
  filePath?: string;
  /** Defaults for order protection when nothing is stored (e.g. from env). */
  defaultOrderProtection?: OrderProtectionSettings;
  ceilings: RiskCeilings;
  /** Disable disk writes (tests). */
  persist?: boolean;
}

export function createSettingsStore(opts: SettingsStoreOptions): SettingsStore {
  const filePath = opts.filePath ?? DEFAULT_SETTINGS_PATH;
  const persist = opts.persist ?? true;
  const protectionDefault = clampOrderProtection(opts.defaultOrderProtection ?? DEFAULT_ORDER_PROTECTION).orderProtection;

  let state: PersistedState = {
    version: 1,
    settings: clampMiniAppSettings(DEFAULT_MINIAPP_SETTINGS, DEFAULT_MINIAPP_SETTINGS, opts.ceilings).settings,
    orderProtection: protectionDefault,
    followedChatIds: [],
    knownChats: [],
  };

  if (persist && fs.existsSync(filePath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<PersistedState>;
      state = {
        version: 1,
        settings: clampMiniAppSettings(raw.settings, state.settings, opts.ceilings).settings,
        orderProtection: clampOrderProtection(raw.orderProtection, protectionDefault).orderProtection,
        followedChatIds: Array.isArray(raw.followedChatIds) ? raw.followedChatIds.map(String) : [],
        knownChats: Array.isArray(raw.knownChats)
          ? raw.knownChats
              .filter((c): c is KnownChat => Boolean(c && typeof c === 'object' && 'chatId' in c))
              .map((c) => ({ chatId: String(c.chatId), title: String(c.title ?? c.chatId), type: c.type ?? 'group', lastMessageAt: typeof c.lastMessageAt === 'number' ? c.lastMessageAt : null }))
          : [],
      };
    } catch (err) {
      console.warn(`[settings] could not read ${filePath}: ${(err as Error).message}; using defaults`);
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
      console.warn(`[settings] could not write ${filePath}: ${(err as Error).message}`);
    }
  }
  function writeSoon(): void {
    if (!persist || writeTimer) return;
    writeTimer = setTimeout(() => {
      writeTimer = null;
      write();
    }, 1_000);
    writeTimer.unref?.();
  }

  return {
    filePath,
    get: () => state,
    saveSettings(input, ceilings) {
      const r = clampMiniAppSettings(input, state.settings, ceilings);
      state = { ...state, settings: r.settings };
      write();
      return r;
    },
    saveOrderProtection(input) {
      const r = clampOrderProtection(input, state.orderProtection);
      state = { ...state, orderProtection: r.orderProtection };
      write();
      return r;
    },
    setFollowed(chatIds) {
      state = { ...state, followedChatIds: [...new Set(chatIds.map(String))] };
      write();
    },
    touchChat(chat) {
      const others = state.knownChats.filter((c) => c.chatId !== chat.chatId);
      state = { ...state, knownChats: [chat, ...others].slice(0, 200) };
      writeSoon();
    },
  };
}
